import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import {
  app,
  ipcMain,
  type IpcMainInvokeEvent,
  type IpcMainServiceWorkerInvokeEvent,
  type ServiceWorkerMain,
  type Session,
  type WebContents,
  type WebFrameMain,
} from "electron";

import { connectNativeHost, type NativePort } from "./native-messaging.ts";

type Owner = ServiceWorkerMain | WebFrameMain;
type Connection = { extensionId: string; port?: NativePort; release(): void };
type Profile = { directories: string[]; owners: Map<Owner, Map<string, Connection>> };
type CallEvent = IpcMainInvokeEvent | IpcMainServiceWorkerInvokeEvent;
const profiles = new Map<Session, Profile>();
const watchedPages = new WeakSet<WebContents>();
let wired = false;

function disconnectOwner(profile: Profile, owner: Owner): void {
  const ports = profile.owners.get(owner);
  if (!ports) return;
  profile.owners.delete(owner);
  // A disconnect can synchronously call back into the port being retired.
  const closing = [...ports.values()];
  ports.clear();
  for (const connection of closing) {
    try {
      connection.port?.disconnect();
    } catch {
      // The native host may have exited before the worker.
    } finally {
      connection.release();
    }
  }
}

function watchPage(profile: Profile, contents: WebContents) {
  if (watchedPages.has(contents)) return;
  watchedPages.add(contents);
  const closePage = () => {
    for (const each of profile.owners.keys()) {
      if ("frameTreeNodeId" in each && (each.isDestroyed() || each.top === contents.mainFrame)) {
        disconnectOwner(profile, each);
      }
    }
  };
  contents.on("render-process-gone", closePage);
  contents.once("destroyed", () => {
    for (const each of profile.owners.keys()) {
      if ("frameTreeNodeId" in each && each.isDestroyed()) disconnectOwner(profile, each);
    }
  });
  contents.on("did-start-navigation", (details) => {
    if (details.isSameDocument) return;
    for (const each of profile.owners.keys()) {
      if ("frameTreeNodeId" in each && each.frameTreeNodeId === details.frame?.frameTreeNodeId) {
        disconnectOwner(profile, each);
      }
    }
  });
}

const connect = Effect.fnUntraced(function* (
  profile: Profile,
  owner: Owner,
  extensionId: string,
  id: string,
  name: string,
) {
  const connections = profile.owners.get(owner) ?? new Map<string, Connection>();
  if (connections.has(id))
    return yield* Effect.fail(new Error("Native messaging port already exists."));
  const task = "startTask" in owner ? owner.startTask() : null;
  const stopped = Deferred.makeUnsafe<never, Error>();
  const connection: Connection = {
    extensionId,
    release() {
      if (Deferred.isDoneUnsafe(stopped)) return;
      Deferred.doneUnsafe(stopped, Effect.fail(new Error("Native messaging port disconnected.")));
      try {
        task?.end();
      } catch {
        // Stopping the worker can already have released its task.
      }
    },
  };
  profile.owners.set(owner, connections);
  connections.set(id, connection);
  const send = (kind: string, payload?: unknown) => {
    if (owner.isDestroyed() || ("detached" in owner && owner.detached)) {
      disconnectOwner(profile, owner);
      return;
    }
    try {
      owner.send("crx:nativeEvent", id, kind, payload);
    } catch {
      disconnectOwner(profile, owner);
    }
  };
  const close = (error?: string) => {
    if (connections.get(id) !== connection) return;
    connections.delete(id);
    if (connections.size === 0) profile.owners.delete(owner);
    connection.release();
    send("disconnect", error);
  };
  const result = yield* Effect.result(
    connectNativeHost(
      profile.directories,
      name,
      extensionId,
      (message) => {
        if (connections.get(id) === connection) send("message", message);
      },
      close,
      stopped,
    ),
  );
  if (result._tag === "Failure") close(result.failure.message);
  else if (connections.get(id) !== connection) result.success.disconnect();
  else connection.port = result.success;
});

const callSite = (event: CallEvent) =>
  event.type === "service-worker"
    ? { session: event.session, owner: event.serviceWorker, url: event.serviceWorker?.scope }
    : { session: event.sender.session, owner: event.senderFrame, url: event.senderFrame?.url };

function verifiedCaller(event: CallEvent, extensionId: unknown) {
  const { session, owner, url } = callSite(event);
  const profile = profiles.get(session);
  const extension =
    typeof extensionId === "string" ? session.extensions.getExtension(extensionId) : null;
  const alive = owner && !owner.isDestroyed();
  if (!profile || !alive || !extension || !url?.startsWith(`chrome-extension://${extension.id}/`)) {
    throw new Error("Not an extension of this browser.");
  }
  const permissions = (extension.manifest as { permissions?: string[] }).permissions;
  if (!permissions?.includes("nativeMessaging"))
    throw new Error("The nativeMessaging permission is required.");
  return { profile, owner, extensionId: extension.id };
}

function parsePortArguments(args: unknown): [id: string, value: unknown] {
  const [id, value] = Array.isArray(args) ? args : [];
  if (typeof id !== "string" || !/^[a-zA-Z0-9-]{1,100}$/.test(id)) {
    throw new Error("Invalid native messaging port.");
  }
  return [id, value];
}

function postToHost({ port }: Connection, message: unknown) {
  if (!port) throw new Error("Native messaging port is still connecting.");
  port.postMessage(message);
}

function disconnectPort(profile: Profile, owner: Owner, id: string, connection: Connection) {
  if (connection.port) {
    connection.port.disconnect();
    return;
  }
  const ports = profile.owners.get(owner);
  ports?.delete(id);
  if (ports?.size === 0) profile.owners.delete(owner);
  connection.release();
}

async function call(event: CallEvent, extensionId: unknown, method: unknown, args: unknown) {
  const caller = verifiedCaller(event, extensionId);
  const { profile, owner } = caller;
  const [id, value] = parsePortArguments(args);
  if (method === "connect") {
    if (typeof value !== "string") throw new Error("Invalid native messaging host name specified.");
    if (event.type === "frame") watchPage(profile, event.sender);
    return Effect.runPromise(connect(profile, owner, caller.extensionId, id, value));
  }
  const connection = profile.owners.get(owner)?.get(id);
  if (connection?.extensionId !== caller.extensionId)
    throw new Error("Attempting to use a disconnected port object.");
  if (method === "postMessage") return postToHost(connection, value);
  if (method === "disconnect") return disconnectPort(profile, owner, id, connection);
  throw new Error("Unknown native messaging method.");
}

export function enableNativeMessaging(session: Session, directories: string[]): void {
  if (profiles.has(session)) return;
  const profile: Profile = { directories, owners: new Map() };
  profiles.set(session, profile);
  if (!wired) {
    wired = true;
    ipcMain.handle("crx:nativeCall", (event, ...args) =>
      call(event as CallEvent, ...(args as [unknown, unknown, unknown])),
    );
    app.on("will-quit", () => {
      for (const each of profiles.values()) {
        for (const owner of each.owners.keys()) disconnectOwner(each, owner);
      }
    });
  }
  const workers = new Map<number, ServiceWorkerMain>();
  session.serviceWorkers.on("running-status-changed", ({ versionId, runningStatus }) => {
    if (runningStatus === "stopped") {
      const worker = workers.get(versionId);
      if (worker) disconnectOwner(profile, worker);
      workers.delete(versionId);
      return;
    }
    if ((runningStatus !== "starting" && runningStatus !== "running") || workers.has(versionId))
      return;
    const worker = session.serviceWorkers.getWorkerFromVersionID(versionId);
    if (!worker || !worker.scope.startsWith("chrome-extension://")) return;
    workers.set(versionId, worker);
    // A worker that stopped and started again is the same object, its handler still there.
    worker.ipc.removeHandler("crx:nativeCall");
    worker.ipc.handle("crx:nativeCall", (event, ...args) =>
      call(event, ...(args as [unknown, unknown, unknown])),
    );
  });
  session.extensions.on("extension-unloaded", (_event, extension) => {
    for (const [owner, ports] of profile.owners) {
      for (const connection of ports.values()) {
        if (connection.extensionId === extension.id) {
          disconnectOwner(profile, owner);
          break;
        }
      }
    }
  });
}
