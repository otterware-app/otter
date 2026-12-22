import * as S from "effect/Schema";
import type { UpcomingEvent } from "@otter/contracts";
import type { AppSettings, NotificationMatch, NotificationSpec, PickedFile } from "@otter/core";

import type { Level } from "./logger.ts";

export const SECRETS_UNAVAILABLE =
  "Otter can't use your keychain, so it didn't save this sign-in. Quit and reopen Otter, and allow it to use the keychain when asked.";

export type MainRequests = {
  /** safeStorage: `text` encrypted with the Keychain's key, as base64. */
  seal: { params: { text: string }; result: string };
  unseal: { params: { sealed: string }; result: string };
  unsealMany: { params: { items: string[] }; result: (string | null)[] };
  openExternal: { params: { url: string }; result: void };
  openFile: { params: { name: string; bytes: Uint8Array }; result: void };
  saveFile: { params: { name: string; bytes: Uint8Array }; result: boolean };
  pickFiles: { params: undefined; result: PickedFile[] };
  browser: { params: { command: string; args: Record<string, unknown> }; result: unknown };
};

export type MainEffect =
  | { kind: "broadcast"; channel: string; params: unknown }
  | ({ kind: "notify" } & NotificationSpec)
  | ({ kind: "dismissNotification" } & NotificationMatch)
  | { kind: "unread"; count: number }
  | { kind: "upcoming"; events: UpcomingEvent[] }
  | { kind: "settings"; settings: AppSettings; patch: Partial<AppSettings> }
  | { kind: "log"; level: Level; scope: string; message: string; data?: string };

export type ToBackend =
  | { type: "invoke"; id: number; channel: string; params: unknown }
  | { type: "reply"; id: number; result?: unknown; error?: string }
  | { type: "resume" }
  | { type: "presence"; active: boolean }
  | { type: "shutdown" };

export type FromBackend =
  | { type: "ready"; channels: string[] }
  | { type: "result"; id: number; result?: unknown; error?: string }
  | {
      type: "request";
      id: number;
      kind: keyof MainRequests;
      params: MainRequests[keyof MainRequests]["params"];
    }
  | ({ type: "effect" } & MainEffect);

const appInfoSchema = S.Struct({
  stateDir: S.String,
  version: S.String,
  packaged: S.Boolean,
  resourcesPath: S.String,
  errorReports: S.Boolean,
});
export type AppInfo = typeof appInfoSchema.Type;
const readAppInfo = S.decodeUnknownSync(S.fromJsonString(appInfoSchema));
const APP_INFO_ENV = "OTTER_APP_INFO";

export const appInfoEnv = (info: AppInfo) => ({ [APP_INFO_ENV]: JSON.stringify(info) });

let info: AppInfo | null = null;

export function appInfo(): AppInfo {
  return (info ??= readAppInfo(process.env[APP_INFO_ENV] ?? "null"));
}
