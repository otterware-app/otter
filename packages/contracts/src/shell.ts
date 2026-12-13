import type { SupportAgent, SupportTerminals, SupportDraft, SupportSession } from "./support.ts";
import type { UpcomingEvent } from "./upcoming.ts";

/** Settings' own panes, before and after the modules'. */
export const APP_SETTINGS_PANES = [
  "general",
  "accounts",
  "appearance",
  "keybindings",
  "modules",
  "extensions",
  "labs",
] as const;
export type AppSettingsPane = (typeof APP_SETTINGS_PANES)[number];
/** One of Settings' own panes, or a module's (`AppModule.settingsPane`: "mail", "drive"…). */
export type SettingsPane = AppSettingsPane | (string & {});
export type SettingsTarget = { pane?: SettingsPane; item?: string };

export type MailtoTarget = { to: string; cc: string; subject: string; body: string };

export type MailApp = { id: string; name: string; path: string };
export type MailAppsResult = { apps: MailApp[]; defaultId: string | null };

export type OpenMessage = { accountId: string; messageId: string; mailbox?: string };

export interface ShellCalls {
  "window:openSettings"(params?: SettingsTarget): void;
  "window:closeMain"(): void;
  "window:open"(params: { href: string }): void;
  "window:getSettingsTarget"(): SettingsTarget | null;
  "window:takePendingOpenMessage"(): OpenMessage | null;
  "app:takePendingMailto"(): MailtoTarget | null;
  "app:getDefaultMailStatus"(): { isDefault: boolean };
  "app:setDefaultMailApp"(params?: { id: string }): { ok: boolean };
  "app:listMailApps"(): MailAppsResult;
  "edit:nativeUndo"(): void;
  "edit:nativeRedo"(): void;
  "support:takeRequested"(): boolean;
  "support:agents"(): SupportAgent[];
  "support:terminals"(): SupportTerminals;
  "support:setTerminal"(params: { id: string | null }): SupportTerminals;
  "support:resumeSession"(): SupportSession | null;
  "support:readDraft"(params: { id: string }): SupportDraft | null;
  "support:forgetSession"(params: { id: string }): void;
  "support:showFiles"(params: { id: string }): void;
  "support:launchAgent"(
    params: Pick<SupportSession, "agent" | "report" | "body" | "diagnostics"> & {
      screenshot?: { mime: string; bytes: Uint8Array };
    },
  ): SupportSession;
}

export interface ShellEvents {
  "settings:open": void;
  "window:closeRequest": void;
  "window:fullScreen": boolean;
  "agent:openChat": string | { id: string; owner: string };
  "calendar:openEvent": UpcomingEvent["ref"];
  "edit:undo": void;
  "edit:redo": void;
  "keybindings:keydown": {
    key: string;
    metaKey?: boolean;
    ctrlKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
  };
  "nav:back": void;
  "nav:forward": void;
  "compose:mailto": void;
  "mail:open": void;
  "mail:syncNow": void;
  "trackpad:scroll-begin": void;
  "trackpad:scroll-end": void;
  "updates:checkRequested": void;
  "support:open": void;
}
