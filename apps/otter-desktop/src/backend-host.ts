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
} from "electron";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { constants } from "node:os";
import * as path from "node:path";

import type { CoreCalls, DesktopBackendCalls } from "@otter/contracts/operations";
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
function readiness() {
  let signal!: () => void;
  const waiting = new Promise<void>((resolve) => {
    signal = resolve;
  });
  return { waiting, signal };
}
let ready = readiness();
let serving = false;
let restart: ReturnType<typeof setTimeout> | undefined;
let nextInvokeId = 1;
const invoking = new Map<
  number,
  { resolve: (value: unknown) => void; reject: (error: Error) => void }
>();
const forwarded = new Set<string>();
reportedByBackend((channel) => forwarded.has(channel));

const RESTART_DELAY_MS = 1_000;
const RESTART_DELAY_MAX_MS = 30_000;
let restartDelay = RESTART_DELAY_MS;

// oxlint-disable-next-line unicorn/require-post-message-target-origin -- a process has none
const send = (message: ToBackend) => backend?.postMessage(message);

export function startBackend(): Promise<void> {
  if (stopping || backend) return ready.waiting;
  clearTimeout(restart);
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
      serve(message.channels);
      restartDelay = RESTART_DELAY_MS;
      send({ type: "presence", active: lastPresence });
      serving = true;
      ready.signal();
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
    if (serving) ready = readiness();
    serving = false;
    // During logout the OS can terminate the backend before Electron sees before-quit.
    if (code === constants.signals.SIGTERM)
      logger.warn("backend", `The mail backend was terminated (${code}). Starting it again.`);
    else logger.error("backend", `The mail backend exited (${code}). Starting it again.`);
    restart = setTimeout(() => void startBackend(), restartDelay);
    restartDelay = Math.min(restartDelay * 2, RESTART_DELAY_MAX_MS);
  });
  return ready.waiting;
}

function rejectInFlight() {
  for (const call of invoking.values()) call.reject(new Error("The mail backend stopped."));
  invoking.clear();
}

/** Settles once the backend serves its channels: the preload holds the page's invokes until then. */
ipcMain.handle("backend:ready", () => ready.waiting);

export function stopBackend(): void {
  if (stopping) return;
  stopping = true;
  clearTimeout(restart);
  ready.signal();
  rejectInFlight();
  send({ type: "shutdown" });
}

type BackendCalls = CoreCalls & DesktopBackendCalls;

export function invokeBackend<K extends keyof BackendCalls>(
  channel: K,
  ...args: Parameters<BackendCalls[K]>
): Promise<ReturnType<BackendCalls[K]>> {
  return forward(channel, args[0]) as Promise<ReturnType<BackendCalls[K]>>;
}

async function forward(channel: string, params?: unknown): Promise<unknown> {
  await ready.waiting;
  if (stopping || !backend || !serving) throw new Error("The mail backend stopped.");
  const child = backend;
  const id = nextInvokeId++;
  return new Promise((resolve, reject) => {
    invoking.set(id, { resolve, reject });
    try {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a process has none
      child.postMessage({ type: "invoke", id, channel, params } satisfies ToBackend);
    } catch (error) {
      invoking.delete(id);
      reject(error);
    }
  });
}

function serve(channels: string[]): void {
  for (const channel of channels) {
    if (channel.startsWith("desktop:") || forwarded.has(channel)) continue;
    forwarded.add(channel);
    ipcMain.handle(channel, (_event, params: unknown) => forward(channel, params));
  }
}

const IDLE_THRESHOLD_SECONDS = 120;
const PRESENCE_POLL_MS = 15_000;
let screenLocked = false;
let systemSuspended = false;
let lastPresence = false;
let presencePoll: ReturnType<typeof setInterval> | null = null;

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
  updatePresence();
  presencePoll = setInterval(updatePresence, PRESENCE_POLL_MS);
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
    if (presencePoll) clearInterval(presencePoll);
    presencePoll = null;
    stopBackend();
  });
});

function receive(message: Exclude<FromBackend, { type: "ready" }>, child: UtilityProcess): void {
  if (message.type === "result") {
    const call = invoking.get(message.id);
    invoking.delete(message.id);
    if (message.error !== undefined) call?.reject(new Error(message.error));
    else call?.resolve(message.result);
  } else if (message.type === "request") {
    const { id, kind, params } = message;
    const reply = (data: ToBackend) => {
      if (backend === child) send(data);
    };
    answer(kind, params).then(
      (result) => reply({ type: "reply", id, result }),
      (err: unknown) =>
        reply({ type: "reply", id, error: err instanceof Error ? err.message : String(err) }),
    );
  } else {
    carryOut(message);
  }
}

async function answer(
  kind: keyof MainRequests,
  params: MainRequests[keyof MainRequests]["params"],
): Promise<unknown> {
  switch (kind) {
    case "seal": {
      const { text } = params as MainRequests["seal"]["params"];
      // The Keychain refused or couldn't be reached (a denied prompt, a locked keychain).
      if (!safeStorage.isEncryptionAvailable()) throw new Error(SECRETS_UNAVAILABLE);
      return safeStorage.encryptString(text).toString("base64");
    }
    case "unseal": {
      const { sealed } = params as MainRequests["unseal"]["params"];
      return safeStorage.decryptString(Buffer.from(sealed, "base64"));
    }
    case "unsealMany": {
      if (!safeStorage.isEncryptionAvailable()) throw new Error(SECRETS_UNAVAILABLE);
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
      await shell.openExternal((params as MainRequests["openExternal"]["params"]).url);
      return;
    }
    case "openFile": {
      const { name, bytes } = params as MainRequests["openFile"]["params"];
      const error = await shell.openPath(await tempFile(name, bytes));
      if (error) throw new Error(error);
      return;
    }
    case "saveFile": {
      const { name, bytes } = params as MainRequests["saveFile"]["params"];
      const result = await dialog.showSaveDialog({ defaultPath: name });
      if (result.canceled || !result.filePath) return false;
      await fs.writeFile(result.filePath, bytes);
      return true;
    }
    case "browser": {
      const { command, args } = params as MainRequests["browser"]["params"];
      return runAgentBrowser(command, args);
    }
    case "pickFiles": {
      const result = await dialog.showOpenDialog({ properties: ["openFile", "multiSelections"] });
      if (result.canceled) return [];
      return Promise.all(
        result.filePaths.map(async (file) => ({
          name: path.basename(file),
          mimeType:
            MIME_BY_EXT[path.extname(file).slice(1).toLowerCase()] ?? "application/octet-stream",
          bytes: new Uint8Array(await fs.readFile(file)),
        })),
      );
    }
  }
}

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

export async function tempFile(name: string, bytes: Uint8Array): Promise<string> {
  const key = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  const file = path.join(app.getPath("temp"), "otter-files", key, sanitizeFilename(name));
  const existing = await fs.stat(file).catch(() => null);
  if (!existing || existing.size !== bytes.length) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await fs.writeFile(tmp, bytes, { mode: 0o600 });
    await fs.rename(tmp, file);
  }
  return file;
}
