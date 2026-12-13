import { ipc } from "@otter/client/bridge";
import type { SettingsTarget, MailtoTarget, MailAppsResult } from "@otter/contracts/shell";
export {
  APP_SETTINGS_PANES,
  type SettingsTarget,
  type SettingsPane,
  type AppSettingsPane,
  type MailtoTarget,
  type MailApp,
  type MailAppsResult,
} from "@otter/contracts/shell";

/** The app's own calls: its windows, Settings, the default mail app, saving a report. */
export const appApi = {
  openExternal: (url: string) => window.desktopBridge.openExternal(url),
  region: () => window.desktopBridge.region(),
  saveSupportReport: (contents: string, filename?: "Otter diagnostics.json") =>
    ipc("support:saveReport", { contents, filename }),

  openSettings: (target?: SettingsTarget): Promise<void> => ipc("window:openSettings", target),
  closeMainWindow: (): Promise<void> => ipc("window:closeMain"),
  openWindow: (href: string): Promise<void> => ipc("window:open", { href }),

  getSettingsTarget: (): Promise<SettingsTarget | null> => ipc("window:getSettingsTarget"),

  takePendingOpenMessage: (): Promise<{
    accountId: string;
    messageId: string;
    mailbox?: string;
  } | null> => ipc("window:takePendingOpenMessage"),

  takePendingMailto: (): Promise<MailtoTarget | null> => ipc("app:takePendingMailto"),

  getDefaultMailStatus: (): Promise<{ isDefault: boolean }> => ipc("app:getDefaultMailStatus"),

  setDefaultMailApp: (id?: string): Promise<{ ok: boolean }> =>
    ipc("app:setDefaultMailApp", id ? { id } : undefined),

  listMailApps: (): Promise<MailAppsResult> => ipc("app:listMailApps"),
};
