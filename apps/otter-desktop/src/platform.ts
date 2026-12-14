import { todoistSignIn } from "./services/todoist-oauth.ts";

import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { type AsyncContext, type Platform, type SqlDatabase, UserError } from "@otter/core";
import { releaseChannel } from "@otter/shared/release-channel";

import { appInfo, SECRETS_UNAVAILABLE } from "./backend-protocol.ts";
import { logger } from "./logger.ts";
import { requestMain, tellMain } from "./main-link.ts";
import { backendOS } from "./os/backend.ts";
import { googleAuth } from "./services/gmail-oauth.ts";
import { connectMailSocket } from "./services/mail-socket.ts";
import { microsoftAuth } from "./services/microsoft-oauth.ts";
import { privateCatalog } from "./services/private-catalog.ts";
import { desktopSupportDiagnostics } from "./services/support-diagnostics.ts";

const home = () => appInfo().stateDir;

async function writeFileAtomic(file: string, data: Uint8Array | string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  // Its own temp file each time: two writes at once mustn't rename each other's.
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  await fs.writeFile(tmp, data, { mode: 0o600 });
  await fs.rename(tmp, file);
}

const SECRETS_FILE = "secrets.json";

let secretsCache: Record<string, string> | null = null;
let secretsLoad: Promise<Record<string, string>> | null = null;

/** One change to secrets.json at a time, so two can't each write over the other's. */
let secretsQueue: Promise<unknown> = Promise.resolve();
function changeSecrets(change: (secrets: Record<string, string>) => Promise<boolean>) {
  const next = secretsQueue.then(async () => {
    const secrets = { ...(await readSecrets()) };
    if (await change(secrets)) {
      secretsCache = secrets;
      await writeFileAtomic(path.join(home(), SECRETS_FILE), JSON.stringify(secrets, null, 2));
    }
  });
  secretsQueue = next.catch(() => {});
  return next;
}

async function readSecrets(): Promise<Record<string, string>> {
  if (secretsCache) return secretsCache;
  secretsLoad ??= fs
    .readFile(path.join(home(), SECRETS_FILE), "utf-8")
    .then((raw) => JSON.parse(raw) as Record<string, string>)
    .catch(() => ({}))
    .then((loaded) => {
      secretsCache = loaded;
      secretsLoad = null;
      return loaded;
    });
  return secretsLoad;
}

let activeDatabase: DatabaseSync | null = null;

function openDatabase(): SqlDatabase {
  const db = new DatabaseSync(path.join(home(), "mail-cache.db"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -16000;
    PRAGMA mmap_size = 134217728;
    PRAGMA busy_timeout = 5000;
  `);
  activeDatabase = db;
  return db as unknown as SqlDatabase;
}

export function closeDesktopDatabase(): void {
  if (!activeDatabase) return;
  try {
    activeDatabase.close();
  } catch {
    // Best-effort close on shutdown.
  }
  activeDatabase = null;
}

export const resumeListeners = new Set<() => void>();
const presenceListeners = new Set<(active: boolean) => void>();
let currentPresence = false;

export function setDesktopPresence(active: boolean): void {
  if (active === currentPresence) return;
  currentPresence = active;
  for (const listener of presenceListeners) listener(active);
}

export function desktopPlatform(): Platform {
  let database: SqlDatabase | null = null;
  return {
    kind: "desktop",
    desktopPlatform: backendOS.platform,
    privateCatalog,
    supportDiagnostics: desktopSupportDiagnostics,
    appVersion: appInfo().version,
    releaseTrack: appInfo().packaged ? releaseChannel(appInfo().version) : "dev",
    errorReports: appInfo().errorReports,
    log: (level, scope, message, data) => logger[level](scope, message, data),

    database: () => (database ??= openDatabase()),
    connect: connectMailSocket,
    files: {
      async read(file) {
        try {
          return new Uint8Array(await fs.readFile(path.join(home(), file)));
        } catch {
          return null;
        }
      },
      write: (file, data) => writeFileAtomic(path.join(home(), file), data),
      remove: (file) => fs.rm(path.join(home(), file), { force: true }),
      async list(dir) {
        const full = path.join(home(), dir);
        const names = await fs.readdir(full).catch(() => [] as string[]);
        const files = await Promise.all(
          names.map(async (name) => {
            const stat = await fs.stat(path.join(full, name)).catch(() => null);
            return stat?.isFile() ? { name, size: stat.size, modifiedAt: stat.mtimeMs } : null;
          }),
        );
        return files.filter((f) => f !== null);
      },
    },
    secrets: {
      async get(name) {
        const sealed = (await readSecrets())[name];
        if (!sealed) return null;
        try {
          return await requestMain("unseal", { sealed });
        } catch (error) {
          // Sealed with a key this Keychain no longer has (another Mac's, a reset Keychain):
          // gone, as if never saved, so its sign-in asks again.
          logger.warn("secrets", "a secret can't be unsealed", { name, error: String(error) });
          return null;
        }
      },
      async set(name, value) {
        const sealed = await requestMain("seal", { text: value }).catch((error: unknown) => {
          if (!(error instanceof Error) || error.message !== SECRETS_UNAVAILABLE) throw error;
          logger.warn("secrets", "the keychain is unavailable, so a secret wasn't saved");
          throw new UserError(SECRETS_UNAVAILABLE);
        });
        await changeSecrets(async (secrets) => {
          secrets[name] = sealed;
          return true;
        });
      },
      delete: (name) =>
        changeSecrets(async (secrets) => {
          if (!(name in secrets)) return false;
          delete secrets[name];
          return true;
        }),
    },
    userFiles: {
      open: (name, bytes) => requestMain("openFile", { name, bytes }),
      save: (name, bytes) => requestMain("saveFile", { name, bytes }),
      pick: () => requestMain("pickFiles", undefined),
    },

    browser: { run: (command, args) => requestMain("browser", { command, args }) },

    google: googleAuth,
    microsoft: microsoftAuth,
    todoistSignIn,
    relayUrl: process.env.OTTER_RELAY_URL?.trim() || "https://relay.otterware.app",
    relaySession: "bearer",
    deviceName: backendOS.deviceName(),

    broadcast: (channel, params) => tellMain({ kind: "broadcast", channel, params }),
    notify: (notification) => tellMain({ kind: "notify", ...notification }),
    dismissNotification: (match) => tellMain({ kind: "dismissNotification", ...match }),
    setUnreadCount: (count) => tellMain({ kind: "unread", count }),
    showUpcoming: (events) => tellMain({ kind: "upcoming", events }),
    onResume(listener) {
      resumeListeners.add(listener);
      return () => resumeListeners.delete(listener);
    },
    onPresence(listener) {
      presenceListeners.add(listener);
      listener(currentPresence);
      return () => presenceListeners.delete(listener);
    },
    asyncContext<T>(): AsyncContext<T> {
      const storage = new AsyncLocalStorage<T>();
      return { run: (value, fn) => storage.run(value, fn), get: () => storage.getStore() };
    },
    offlineDownloads: true,
    translator: backendOS.translator,
  };
}
