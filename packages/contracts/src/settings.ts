export type NotificationsMode = "off" | "inbox" | "all";

export type AgentNotificationsMode = "off" | "needs-you" | "all";

export type AppSettings = {
  syncIntervalSeconds: number;
  notificationsMode: NotificationsMode;
  agentNotificationsMode: AgentNotificationsMode;
  /** A notification when each event says. */
  calendarReminders: boolean;
  launchAtLogin: boolean;
  dockBadgeEnabled: boolean;
  /** Otter in the Mac's menu bar: what Calendar puts there, and the window under it. */
  menuBar: boolean;
  /** Opens and closes that window from any app: an Electron accelerator ("Alt+Command+C"), or null for none. */
  menuBarShortcut: string | null;
  /** Languages the user reads (BCP-47 codes, first = where translations go).
      Empty until set: the renderer then falls back to the system languages. */
  readLanguages: string[];
  autoTranslate: boolean;
  errorReports: boolean;
  /** Anonymous usage (docs/analytics.md): null until the user is asked; follows the Otter account. */
  usageAnalytics: boolean | null;
};

export const DEFAULT_SETTINGS: AppSettings = {
  syncIntervalSeconds: 30,
  notificationsMode: "inbox",
  agentNotificationsMode: "all",
  calendarReminders: true,
  launchAtLogin: true,
  dockBadgeEnabled: false,
  menuBar: true,
  menuBarShortcut: null,
  readLanguages: [],
  autoTranslate: false,
  errorReports: true,
  usageAnalytics: null,
};
