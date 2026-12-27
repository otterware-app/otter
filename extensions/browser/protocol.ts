export type Visit = { url: string; title: string; time: number };
export type Download = {
  id: number;
  filename: string;
  path: string;
  state: "progressing" | "completed" | "cancelled" | "interrupted";
  received: number;
  total: number;
  paused: boolean;
};
export type ImportSource = { id: string; name: string; extensions: { id: string; name: string }[] };
export type ImportResult = { cookies: number; extensions: number; failed: string[] };
export type SitePermission = "camera" | "microphone" | "location" | "notifications" | "clipboard";
export type Request = {
  id: string;
  webContentsId: number;
  site: string;
  permissions: SitePermission[];
};
export type Extension = {
  id: string;
  name: string;
  version: string;
  description: string;
  icon: string | null;
  optionsUrl: string | null;
  enabled: boolean;
  siteAccess: string;
  permissions: string[];
};
export type ExtensionAction = {
  id: string;
  name: string;
  title: string;
  icon: string | null;
  badgeText: string;
  badgeBackgroundColor: string;
  badgeTextColor: string;
  hasPopup: boolean;
  enabled: boolean;
  optionsUrl: string | null;
};

export type DownloadAction = "open" | "show" | "cancel" | "pause" | "resume" | "remove";

export interface BrowserCalls {
  "browser:extensions"(): Extension[];
  "browser:removeExtension"(id: string): void;
  "browser:setExtensionEnabled"(params: { id: string; enabled: boolean }): void;
  "browser:loadUnpacked"(): Extension | null;
  "browser:extensionActions"(): ExtensionAction[];
  "browser:runAction"(params: {
    id: string;
    anchor: { x: number; y: number; width: number; height: number };
  }): void;
  "browser:activeTab"(id: number): void;
  "browser:tabCreated"(params: { requestId: string; webContentsId: number }): void;
  "browser:clearData"(params?: { origin: string }): void;
  "browser:diagnostics"(params: { minutes: number; sites: boolean }): string;
  "browser:saveDiagnostics"(contents: string): boolean;
  "browser:importSources"(): ImportSource[];
  "browser:import"(params: {
    source: string;
    cookies: boolean;
    extensions: string[];
  }): ImportResult;
  "browser:owners"(owners: Array<readonly [number, string]>): void;
  "browser:holdForUser"(id: number): void;
  "browser:letAgentsIn"(id: number): void;
  "browser:thumbnails"(ids: number[]): Record<number, string | null>;
  "browser:pendingPermissions"(id: number): Request[];
  "browser:answerPermission"(params: { id: string; allow: boolean; remember: boolean }): void;
  "browser:sitePermissions"(origin: string): Partial<Record<SitePermission, boolean>>;
  "browser:forgetPermissions"(origin: string): void;
  "browser:screenshot"(id: number): boolean;
  "browser:downloads"(): Download[];
  "browser:downloadAction"(params: { id: number; action: DownloadAction }): void;
  "browser:clearDownloads"(): void;
  "browser:history"(params: { query: string }): Visit[];
  "browser:suggest"(typed: string): Visit[];
  "browser:clearHistory"(): void;
}

type Page = { webContentsId: number };

export interface BrowserEvents {
  "browser:openTab": {
    url: string;
    background?: boolean;
    requestId?: string;
    chatId?: string;
    /** The page whose link or script asked for it. */
    from?: number;
  };
  "browser:takeTab": Page & { chatId: string };
  "browser:agentWorking": Page & { working: boolean };
  "browser:agentControl": Page & { control: "agent" | "user" | null };
  "browser:newTab": void;
  "browser:focusAddress": void;
  "browser:previousTab": void;
  "browser:selectTab": Page;
  "browser:closeTab": Page;
  "browser:find": Page;
  "browser:switchTabs": { back?: boolean };
  "browser:switchTabsDone": void;
  "browser:downloadsChanged": void;
  "browser:downloadStarted": { id: number };
  "browser:permissionRequest": Request;
  "browser:permissionAnswered": { id: string };
  "browser:extensionsChanged": void;
  "browser:extensionActionsChanged": void;
  "browser:openExtensionPopup": { id: string };
}
