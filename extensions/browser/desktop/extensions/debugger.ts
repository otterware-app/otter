import type { Extension, WebContents } from "electron";

import { host } from "../host.ts";
import { deliver } from "./events.ts";
import { manifestOf, type Call } from "./manifest.ts";
import { tabContents, openTabIds } from "./tabs.ts";

type Connection = {
  extensionId: string;
  release: () => void;
};
const connections = new Map<number, Connection>();
export const extensionDebugs = (id: number) => connections.has(id);

function debuggee(extension: Extension, target: unknown): WebContents {
  if (!(manifestOf(extension).permissions ?? []).includes("debugger")) {
    throw new Error("This extension doesn't have the debugger permission.");
  }
  const tabId = (target as { tabId?: unknown } | undefined)?.tabId;
  const contents = typeof tabId === "number" ? tabContents(tabId) : undefined;
  if (!contents || contents.isDestroyed())
    throw new Error(`No tab with given id ${String(tabId)}.`);
  return contents;
}

function attachDebugger(extension: Extension, contents: WebContents) {
  const tabId = contents.id;
  const debug = contents.debugger;
  const owned = !debug.isAttached();
  if (owned) debug.attach("1.3");
  const stop = () => {
    if (connections.get(tabId) !== connection) return;
    connections.delete(tabId);
    debug.off("message", message);
    debug.off("detach", detach);
    contents.off("destroyed", stop);
  };
  const message = (_event: unknown, method: string, params: unknown, sessionId: string) => {
    void deliver(extension.id, "debugger.onEvent", [
      { tabId, ...(sessionId ? { sessionId } : {}) },
      method,
      params,
    ]);
  };
  const detach = (_event: unknown, reason: string) => {
    stop();
    void deliver(extension.id, "debugger.onDetach", [{ tabId }, reason || "target_closed"]);
  };
  const connection = {
    extensionId: extension.id,
    release: () => {
      if (connections.get(tabId) !== connection) return;
      stop();
      if (owned && !contents.isDestroyed() && debug.isAttached()) debug.detach();
    },
  };
  connections.set(tabId, connection);
  debug.on("message", message);
  debug.on("detach", detach);
  contents.once("destroyed", stop);
}

export function releaseDebuggers(id: string) {
  for (const target of connections.values()) {
    if (target.extensionId !== id) continue;
    try {
      target.release();
    } catch (error) {
      host().logger.warn("extensions", "Couldn't release an extension debugger", {
        extensionId: id,
        error: String(error),
      });
    }
  }
}

export function debuggerCalls(agentDrives: (tabId: number) => boolean): Record<string, Call> {
  return {
    "debugger.attach": (extension, [target]) => {
      const contents = debuggee(extension, target);
      const tabId = contents.id;
      if (connections.has(tabId) || agentDrives(tabId)) {
        throw new Error("Another debugger is already attached to the tab with id: " + tabId + ".");
      }

      attachDebugger(extension, contents);
    },
    "debugger.detach": (extension, [target]) => {
      const contents = debuggee(extension, target);
      const connection = connections.get(contents.id);
      if (connection?.extensionId !== extension.id) {
        throw new Error(`Debugger is not attached to the tab with id: ${contents.id}.`);
      }
      connection.release();
    },
    "debugger.sendCommand": (extension, [target, method, params]) => {
      const contents = debuggee(extension, target);
      if (connections.get(contents.id)?.extensionId !== extension.id) {
        throw new Error(`Debugger is not attached to the tab with id: ${contents.id}.`);
      }
      const sessionId = (target as { sessionId?: unknown }).sessionId;
      return contents.debugger.sendCommand(
        String(method),
        (params ?? {}) as Record<string, unknown>,
        typeof sessionId === "string" ? sessionId : undefined,
      );
    },
    "debugger.getTargets": (extension) =>
      openTabIds().map((tabId) => {
        const contents = tabContents(tabId)!;
        return {
          type: "page",
          id: String(tabId),
          tabId,
          title: contents.getTitle(),
          url: contents.getURL(),
          attached: connections.get(tabId)?.extensionId === extension.id,
        };
      }),
  };
}
