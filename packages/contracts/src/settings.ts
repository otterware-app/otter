import * as G from "effect/SchemaGetter";
import * as Struct from "effect/Struct";
import * as S from "effect/Schema";

const writable = S.Struct({
  syncIntervalSeconds: S.Finite.check(S.isGreaterThanOrEqualTo(0)).pipe(
    S.decode({
      decode: G.transform((value) => Math.min(Math.round(value), 24 * 60 * 60)),
      encode: G.passthrough(),
    }),
  ),
  notificationsMode: S.Literals(["off", "inbox", "all"]),
  agentNotificationsMode: S.Literals(["off", "needs-you", "all"]),
  calendarReminders: S.Boolean,
  calendarMenuBar: S.Boolean,
  calendarMenuBarHours: S.Int.check(S.isGreaterThanOrEqualTo(1), S.isLessThanOrEqualTo(24)),
  launchAtLogin: S.Boolean,
  dockBadgeEnabled: S.Boolean,
  errorReports: S.Boolean,
  usageAnalytics: S.Boolean,
});

export const settingsPatch = writable.mapFields(Struct.map(S.optional));
export type SettingsPatch = typeof settingsPatch.Encoded;
export type SyncSettings = Omit<typeof writable.Type, "usageAnalytics"> & {
  /** No decision yet. Only an explicit yes or no is writable. */
  usageAnalytics: boolean | null;
};
export type NotificationsMode = SyncSettings["notificationsMode"];
export type AgentNotificationsMode = SyncSettings["agentNotificationsMode"];

/** Translation owns edits to these two settings through its own operation table. */
export const appSettings = S.Struct({
  ...writable.fields,
  usageAnalytics: S.NullOr(S.Boolean),
  readLanguages: S.mutable(S.Array(S.String)),
  autoTranslate: S.Boolean,
}).mapFields(Struct.map(S.mutableKey));
export type AppSettings = typeof appSettings.Type;

export const DEFAULT_SETTINGS: AppSettings = {
  syncIntervalSeconds: 30,
  notificationsMode: "inbox",
  agentNotificationsMode: "all",
  calendarReminders: true,
  calendarMenuBar: true,
  calendarMenuBarHours: 12,
  launchAtLogin: true,
  dockBadgeEnabled: false,
  readLanguages: [],
  autoTranslate: false,
  errorReports: true,
  usageAnalytics: null,
};
