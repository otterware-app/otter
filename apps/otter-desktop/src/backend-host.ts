import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import { Backend, Otter } from "@otter/contracts/rpc/groups";
import { RpcSchema } from "effect/rpc";
import { BackendStopped } from "@otter/contracts/failures";
import {
  requestClient,
  defect,
  failure,
  type Input,
  type Respond,
} from "@otter/contracts/rpc/transport";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schedule from "effect/Schedule";
import { attempt, evaluate } from "@otter/shared/effects";
import { runAgentBrowser } from "@otter/extension-browser/main";
import {
  app,
  dialog,
  ipcMain,
  powerMonitor,
  safeStorage,
  shell,
  utilityProcess,
  type UtilityProcess,
  type WebContents,
} from "electron";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { constants } from "node:os";
import * as path from "node:path";

import type { Calls } from "@otter/contracts/rpc/schema";
import type { AppSettings, ErrorReportsConfig } from "@otter/core";

import {
  appInfoEnv,
  type FromBackend,
  type MainEffect,
  type MainRequests,
  SECRETS_UNAVAILABLE,
  type ToBackend,
} from "./backend-protocol.ts";
import { followErrorReportsConfig, reportedByBackend, sendsErrorReports } from "./error-reports.ts";
import { broadcast } from "./ipc.ts";
import { logger, writeLog } from "./logger.ts";
import { setMenuBarEnabled, setMenuBarHours, setUpcomingEvents } from "./menu-bar.ts";
import { hostOS } from "./os/index.ts";
import { dismissNotification, showNotification } from "./services/notifications.ts";

let backend: UtilityProcess | null = null;
let stopping = false;
let ready = Deferred.makeUnsafe<void>();
let serving = false;
let restart: Fiber.Fiber<void> | undefined;
let nextInvokeId = 1;
reportedByBackend((channel) => Otter.requests.has(channel));
const scope = Scope.makeUnsafe();

const RESTART_DELAY_MS = 1_000;
const RESTART_DELAY_MAX_MS = 30_000;
let restartDelay = RESTART_DELAY_MS;

// oxlint-disable-next-line unicorn/require-post-message-target-origin -- a process has none
const send = (message: ToBackend) => backend?.postMessage(message);

export function startBackend(): Promise<void> {
  if (stopping || backend) return Effect.runPromise(Deferred.await(ready));
  restart?.interruptUnsafe();
  restart = undefined;
  const child = utilityProcess.fork(path.join(__dirname, "backend.cjs"), [], {
    serviceName: "Otter Backend",
    env: {
      ...process.env,
      ...appInfoEnv({
        stateDir: app.getPath("userData"),
        version: app.getVersion(),
        packaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        errorReports: sendsErrorReports,
      }),
    },
  });
  backend = child;
  child.on("message", (message: FromBackend) => {
    if (backend !== child) return;
    if (message.type === "ready") {
      if (stopping) return;

      restartDelay = RESTART_DELAY_MS;
      send({ type: "presence", active: lastPresence });
      serving = true;
      Deferred.doneUnsafe(ready, Effect.void);
    } else {
      receive(message, child);
    }
  });
  child.on("exit", (code) => {
    if (backend !== child) return;
    backend = null;
    rejectInFlight();
    if (stopping) return;
    // Unsent calls survive a startup failure. Accepted writes are never replayed.
    if (serving) ready = Deferred.makeUnsafe<void>();
    serving = false;
    // During logout the OS can terminate the backend before Electron sees before-quit.
    if (code === constants.signals.SIGTERM)
      logger.warn("backend", `The mail backend was terminated (${code}). Starting it again.`);
    else logger.error("backend", `The mail backend exited (${code}). Starting it again.`);
    restart = Effect.runFork(
      Effect.sleep(restartDelay).pipe(
        Effect.map(() => {
          restart = undefined;
          void startBackend();
        }),
      ),
    );
    restartDelay = Math.min(restartDelay * 2, RESTART_DELAY_MAX_MS);
  });
  return Effect.runPromise(Deferred.await(ready));
}

type Requests = Map<string | number, number>;
const calls = new Map<
  number,
  { requests: Requests; original: string | number; streaming: boolean; respond: Respond }
>();
const renderers = new WeakMap<WebContents, Requests>();
const main: Requests = new Map();

function forget(id: number) {
  const call = calls.get(id);
  if (call) call.requests.delete(call.original);
  calls.delete(id);
}
function rejectInFlight() {
  for (const [id, call] of calls) {
    forget(id);
    call.respond(failure(id, new BackendStopped()));
  }
}

function requestsFor(sender: WebContents) {
  const current = renderers.get(sender);
  if (current) return current;
  const requests: Requests = new Map();
  renderers.set(sender, requests);
  const close = () => {
    renderers.delete(sender);
    sender.off("did-navigate", close);
    sender.off("render-process-gone", close);
    sender.off("destroyed", close);
    for (const id of requests.values()) {
      if (calls.get(id)?.streaming)
        send({ type: "rpc", message: { _tag: "Interrupt", requestId: id } });
      forget(id);
    }
  };
  sender.once("did-navigate", close);
  sender.once("render-process-gone", close);
  sender.once("destroyed", close);
  return requests;
}

export function stopBackend(): void {
  if (stopping) return;
  stopping = true;
  restart?.interruptUnsafe();
  restart = undefined;
  Deferred.doneUnsafe(ready, Effect.void);
  rejectInFlight();
  Effect.runFork(Scope.close(scope, Exit.void));
  send({ type: "shutdown" });
}

function forwardRpc(requests: Requests, message: Input, respond: Respond) {
  const original = message._tag === "Request" ? message.id : message.requestId;
  if (message._tag !== "Request") {
    const id = requests.get(original);
    if (id !== undefined) send({ type: "rpc", message: { ...message, requestId: id } });
    return;
  }
  if (stopping || !backend || !serving || requests.has(original)) {
    respond(failure(original, new BackendStopped()));
    return;
  }
  const id = nextInvokeId++;
  requests.set(original, id);
  const method = Backend.requests.get(message.tag);
  const streaming = !!method && RpcSchema.isStreamSchema(method.successSchema);
  calls.set(id, {
    requests,
    original,
    streaming,
    respond: (response) => respond({ ...response, requestId: original }),
  });
  send({ type: "rpc", message: { ...message, id } });
}
ipcMain.on("otter:rpc", (event, message: Input) => {
  if (message._tag === "Request" && !Otter.requests.has(message.tag)) {
    event.reply("otter:rpc", defect(message.id, new Error("Unknown request.")));
    return;
  }
  const requests = requestsFor(event.sender);
  void Effect.runPromise(Deferred.await(ready)).then(() => {
    if (renderers.get(event.sender) === requests)
      forwardRpc(requests, message, (response) => {
        if (!event.sender.isDestroyed()) event.reply("otter:rpc", response);
      });
  });
});

type BackendCalls = Calls<typeof Backend>;

export function invokeBackend<K extends keyof BackendCalls>(
  channel: K,
  ...args: Parameters<BackendCalls[K]>
): Promise<ReturnType<BackendCalls[K]>> {
  return Effect.runPromise(
    Deferred.await(ready).pipe(Effect.andThen(() => request(channel, args[0]))),
  ) as Promise<ReturnType<BackendCalls[K]>>;
}
const request = requestClient(
  Backend,
  (message, respond) => forwardRpc(main, message, respond),
  scope,
);

const IDLE_THRESHOLD_SECONDS = 120;
const PRESENCE_POLL_MS = 15_000;
let screenLocked = false;
let systemSuspended = false;
let lastPresence = false;
let presencePoll: Fiber.Fiber<number> | null = null;

function computePresence(): boolean {
  if (screenLocked || systemSuspended) return false;
  try {
    return powerMonitor.getSystemIdleTime() < IDLE_THRESHOLD_SECONDS;
  } catch {
    return false;
  }
}

function updatePresence(): void {
  const next = computePresence();
  if (next === lastPresence) return;
  lastPresence = next;
  send({ type: "presence", active: next });
}

void app.whenReady().then(() => {
  presencePoll = Effect.runFork(
    Effect.sync(updatePresence).pipe(Effect.repeat(Schedule.fixed(PRESENCE_POLL_MS))),
  );
  powerMonitor.on("suspend", () => {
    systemSuspended = true;
    updatePresence();
  });
  powerMonitor.on("resume", () => {
    systemSuspended = false;
    send({ type: "resume" });
    updatePresence();
  });
  powerMonitor.on("lock-screen", () => {
    screenLocked = true;
    updatePresence();
  });
  powerMonitor.on("unlock-screen", () => {
    screenLocked = false;
    updatePresence();
  });
  app.on("browser-window-focus", updatePresence);
  app.on("before-quit", () => {
    // Shut down the backend in parallel with windows closing, rather than waiting for will-quit.
    presencePoll?.interruptUnsafe();
    presencePoll = null;
    stopBackend();
  });
});

function receive(message: Exclude<FromBackend, { type: "ready" }>, child: UtilityProcess): void {
  if (message.type === "rpc") {
    const { response } = message;
    const id = Number(response.requestId);
    const call = calls.get(id);
    if (response._tag === "Exit") forget(id);
    call?.respond(response);
  } else if (message.type === "request") {
    const { id, kind, params } = message;
    const reply = (data: ToBackend) => {
      if (backend === child) send(data);
    };
    Effect.runPromise(answer(kind, params)).then(
      (result) => reply({ type: "reply", id, result }),
      (err: unknown) =>
        reply({ type: "reply", id, error: err instanceof Error ? err.message : String(err) }),
    );
  } else {
    carryOut(message);
  }
}

const answer = Effect.fnUntraced(function* (
  kind: keyof MainRequests,
  params: MainRequests[keyof MainRequests]["params"],
): Effect.fn.Return<unknown, Error> {
  switch (kind) {
    case "seal": {
      const { text } = params as MainRequests["seal"]["params"];
      // The Keychain refused or couldn't be reached (a denied prompt, a locked keychain).
      if (!(yield* evaluate(() => safeStorage.isEncryptionAvailable())))
        return yield* Effect.fail(new Error(SECRETS_UNAVAILABLE));
      return yield* evaluate(() => safeStorage.encryptString(text).toString("base64"));
    }
    case "unseal": {
      const { sealed } = params as MainRequests["unseal"]["params"];
      return yield* evaluate(() => safeStorage.decryptString(Buffer.from(sealed, "base64")));
    }
    case "unsealMany": {
      if (!(yield* evaluate(() => safeStorage.isEncryptionAvailable())))
        return yield* Effect.fail(new Error(SECRETS_UNAVAILABLE));
      const { items } = params as MainRequests["unsealMany"]["params"];
      return items.map((sealed) => {
        try {
          return safeStorage.decryptString(Buffer.from(sealed, "base64"));
        } catch {
          return null;
        }
      });
    }
    case "openExternal": {
      yield* attempt(() =>
        shell.openExternal((params as MainRequests["openExternal"]["params"]).url),
      );
      return;
    }
    case "openFile": {
      const { name, bytes } = params as MainRequests["openFile"]["params"];
      const file = yield* tempFile(name, bytes);
      const error = yield* attempt(() => shell.openPath(file));
      if (error) return yield* Effect.fail(new Error(error));
      return;
    }
    case "saveFile": {
      const { name, bytes } = params as MainRequests["saveFile"]["params"];
      const result = yield* attempt(() => dialog.showSaveDialog({ defaultPath: name }));
      if (result.canceled || !result.filePath) return false;
      yield* attempt(() => fs.writeFile(result.filePath, bytes));
      return true;
    }
    case "browser": {
      const { command, args } = params as MainRequests["browser"]["params"];
      return yield* attempt(() => runAgentBrowser(command, args));
    }
    case "pickFiles": {
      const result = yield* attempt(() =>
        dialog.showOpenDialog({ properties: ["openFile", "multiSelections"] }),
      );
      if (result.canceled) return [];
      return yield* Effect.forEach(
        result.filePaths,
        (file) =>
          attempt(() => fs.readFile(file)).pipe(
            Effect.map((bytes) => ({
              name: path.basename(file),
              mimeType:
                MIME_BY_EXT[path.extname(file).slice(1).toLowerCase()] ??
                "application/octet-stream",
              bytes: new Uint8Array(bytes),
            })),
          ),
        { concurrency: "unbounded" },
      );
    }
  }
});

function carryOut(effect: MainEffect): void {
  switch (effect.kind) {
    case "broadcast":
      if (effect.channel === "errorReports:changed")
        followErrorReportsConfig(effect.params as ErrorReportsConfig);
      broadcast(effect.channel, effect.params);
      return;
    case "notify":
      return showNotification(effect, (target) => invokeBackend("gmail:trashMessage", target));
    case "dismissNotification":
      return dismissNotification(effect);
    case "unread":
      unreadCount = effect.count;
      showDockBadge();
      return;
    case "upcoming":
      setUpcomingEvents(effect.events);
      return;
    case "settings":
      applySettings(effect.settings, effect.patch);
      return;
    case "log":
      writeLog(effect.level, effect.scope, effect.message, effect.data);
      return;
  }
}

let unreadCount = 0;
let dockBadgeEnabled = false;

function showDockBadge(): void {
  hostOS.setBadge(dockBadgeEnabled ? unreadCount : 0);
}

export function setDockBadgeEnabled(enabled: boolean): void {
  dockBadgeEnabled = enabled;
  showDockBadge();
}

function applySettings(settings: AppSettings, patch: Partial<AppSettings>): void {
  if (patch.dockBadgeEnabled !== undefined) {
    setDockBadgeEnabled(settings.dockBadgeEnabled);
  }
  if (patch.launchAtLogin !== undefined) {
    hostOS.setLaunchAtLogin(settings.launchAtLogin);
  }
  if (patch.calendarMenuBar !== undefined) setMenuBarEnabled(settings.calendarMenuBar);
  if (patch.calendarMenuBarHours !== undefined) setMenuBarHours(settings.calendarMenuBarHours);
}

const MIME_BY_EXT: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  svg: "image/svg+xml",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  html: "text/html",
  json: "application/json",
  xml: "application/xml",
  ics: "text/calendar",
  zip: "application/zip",
  gz: "application/gzip",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  mp4: "video/mp4",
  mov: "video/quicktime",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

function sanitizeFilename(name: string): string {
  const cleaned = name.replace(/[/\\]/g, "_").replace(/^\.+/, "").trim();
  return cleaned || "attachment";
}

export const tempFile = Effect.fnUntraced(function* (name: string, bytes: Uint8Array) {
  const key = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  const file = path.join(app.getPath("temp"), "otter-files", key, sanitizeFilename(name));
  const existing = yield* attempt(() => fs.stat(file)).pipe(Effect.orElseSucceed(() => null));
  if (!existing || existing.size !== bytes.length) {
    yield* attempt(() => fs.mkdir(path.dirname(file), { recursive: true }));
    const tmp = `${file}.${process.pid}.tmp`;
    yield* attempt(() => fs.writeFile(tmp, bytes, { mode: 0o600 }));
    yield* attempt(() => fs.rename(tmp, file));
  }
  return file;
});
