import { z } from "zod";

const writable = z.strictObject({
  syncIntervalSeconds: z
    .number()
    .nonnegative()
    .transform((value) => Math.min(Math.round(value), 24 * 60 * 60)),
  notificationsMode: z.enum(["off", "inbox", "all"]),
  agentNotificationsMode: z.enum(["off", "needs-you", "all"]),
  calendarReminders: z.boolean(),
  calendarMenuBar: z.boolean(),
  calendarMenuBarHours: z.number().int().min(1).max(24),
  launchAtLogin: z.boolean(),
  dockBadgeEnabled: z.boolean(),
  errorReports: z.boolean(),
  usageAnalytics: z.boolean(),
});

export const settingsPatch = writable.partial();
export type SettingsPatch = z.input<typeof settingsPatch>;
export type SyncSettings = Omit<z.output<typeof writable>, "usageAnalytics"> & {
  /** No decision yet. Only an explicit yes or no is writable. */
  usageAnalytics: boolean | null;
};
export type NotificationsMode = SyncSettings["notificationsMode"];
export type AgentNotificationsMode = SyncSettings["agentNotificationsMode"];

/** Translation owns edits to these two settings through its own operation table. */
export type AppSettings = SyncSettings & {
  /** BCP-47 codes in reading order. An empty list follows the system languages. */
  readLanguages: string[];
  autoTranslate: boolean;
};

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
