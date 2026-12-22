import type { CatalogOperations } from "@otterware/sdk/host";
import type { ConnectionOperations } from "./connections.ts";
export type { ConnectionOperations };
import type { ShellCalls } from "./shell.ts";
import type { SupportOperations, ErrorReportOperations } from "./support.ts";
import type { AgentOperations, ChatOperations } from "./agent-operations.ts";
import type { MailOperations, AttachmentFileParams } from "./mail-operations.ts";
import type { CalendarOperations } from "./calendar.ts";
import type { AppSettings, SettingsPatch } from "./settings.ts";
import type { OtterAccountState, OtterDevice } from "./index.ts";
import type { PutPushDeviceRequest, NotificationConnection } from "./relay.ts";
import type { AgentAccess, AgentTokens, ConnectedAgent } from "./agent-tokens.ts";

export interface AccountOperations {
  getState(): OtterAccountState;
  signIn(params?: { callbackURL?: string }): OtterAccountState | { redirectTo: string } | null;
  cancelSignIn(): void;
  signOut(): OtterAccountState;
  listDevices(): OtterDevice[];
  signOutDevice(params: { token: string }): void;
  deleteAccount(): OtterAccountState;
  notificationConnections(): {
    connections: NotificationConnection[];
    providers: Record<string, boolean>;
  };
  connectNotifications(params: { accountId: string }): { url: string } | { connected: true };
  disconnectNotifications(params: { accountId: string }): void;
  setMailPushDevice(params: { userId: string; device: PutPushDeviceRequest | null }): void;
  setAgentPushDevice(params: {
    userId: string;
    device: Pick<PutPushDeviceRequest, "token" | "topic" | "environment"> | null;
  }): void;
}

/** A command's shortcut. An empty key means the command has none. */
export type KeybindingRule = { key: string; command: string };
export type KeybindingsFile = { rules: KeybindingRule[] | null };

export interface SettingsOperations {
  get(): AppSettings;
  set(params: SettingsPatch): AppSettings;
}

/** Only keys are stored and synced. The other fields describe the local snapshot. */
export const UI_PREFERENCE_FIELDS = {
  owner: "$owner",
  canImport: "$canImport",
  keys: [
    "otter:theme-source",
    // Load custom themes before applying the selection.
    "otter:themes:v1",
    "otter:theme",
    "otter:root-layout",
    "otter:contrast",
    "otter:glass-opacity",
    "otter:interface-font-size",
    "otter:reading-width",
    "otter:navigation-style",
    "otter:show-workspace-name",
    "otter:show-module-indicators",
    "otter:group-messages-by-day",
    "otter:full-width-rows",
    "otter:unread-style",
    "otter:full-width-messages",
    "otter:mail-layout",
    "otter:open-messages-with-arrows",
    "otter:mark-read-delay",
    "gmail:panel-animation-duration",
    "gmail:advance-direction",
    "assistant:favorite-models",
    "assistant:hidden-models",
    "assistant:follow-up-behavior",
    "assistant:auto-settle-days",
    "mail:mailboxes",
    "mail:custom-mailboxes",
    "mail:alias-mail-apart",
    "mail:sidebar",
    // Before otter:modules, which reads it until it's first written; older devices still write it.
    "otter:extensions:disabled",
    "otter:modules",
    "otter:labs",
    "calendar:week-start",
    "calendar:show-weekends",
    "calendar:show-week-numbers",
    "calendar:show-declined",
    "calendar:time-format",
    "calendar:meetings-by-default",
    "calendar:default-calendar",
    "calendar:colors",
    "calendar:teams",
    "calendar:shown",
    "calendar:off",
    "browser:solve-captchas",
  ],
} as const;

export const OLD_THEME_KEYS = ["otter:theme:light", "otter:theme:dark"] as const;

/** System keeps a custom choice over the stock theme, then prefers light. */
export function previousTheme(get: (name: string) => unknown): string | undefined {
  const [light, dark] = OLD_THEME_KEYS.map(get);
  const source = get("otter:theme-source");
  const preferDark = source === "dark" || (source !== "light" && light === "otter");
  const first = preferDark ? dark : light;
  return [first, light, dark].find((id): id is string => typeof id === "string" && !!id);
}

export interface PreferenceOperations {
  getUi(params?: { initialize?: boolean }): Partial<Record<string, string>>;
  setUi(params: { key: string; value: string; owner?: string | null; missing?: boolean }): void;
}
export interface KeybindingOperations {
  read(params?: { owner?: string | null }): KeybindingsFile;
  write(params: { rules: KeybindingRule[]; owner?: string | null }): KeybindingsFile;
}

export interface ConnectedAgentOperations {
  listAgents(): AgentTokens<ConnectedAgent>;
  addAgent(params: { name: string; access: AgentAccess }): string;
  setAgentAccess(params: { id: string; access: AgentAccess }): void;
  removeAgent(params: { id: string }): void;
}

export type DomainOperations = {
  catalog: CatalogOperations;
  support: SupportOperations;
  errorReports: ErrorReportOperations;
  gmail: MailOperations;
  calendar: CalendarOperations;
  agent: AgentOperations;
  chats: ChatOperations;
  otter: AccountOperations;
  connections: ConnectionOperations;
  settings: SettingsOperations;
  preferences: PreferenceOperations;
  keybindings: KeybindingOperations;
};

export type Channels<Name extends string, Domain> = {
  [K in keyof Domain & string as `${Name}:${K}`]: Domain[K];
};

type DomainChannels = {
  [D in keyof DomainOperations]: (calls: Channels<D, DomainOperations[D]>) => void;
}[keyof DomainOperations];

export type CoreCalls = DomainChannels extends (calls: infer All) => void ? All : never;

export type DesktopBackendCalls = Channels<"mcp", ConnectedAgentOperations> & {
  "desktop:syncAll"(): { ok: true };
  "desktop:attachmentBytes"(params: Omit<AttachmentFileParams, "filename">): Uint8Array;
};

export type ClientCalls = CoreCalls &
  ShellCalls &
  Channels<"mcp", ConnectedAgentOperations> & {
    "gmail:dragAttachment"(params: AttachmentFileParams): { ok: boolean };
  };

/** The transport accepts untrusted input. Each handler validates its payload before use. */
export type RegisterHandler<
  Calls extends Record<keyof Calls, (...args: never[]) => unknown>,
  Event,
> = <K extends keyof Calls & string>(
  channel: K,
  handler: (event: Event, params: unknown) => ReturnType<Calls[K]> | Promise<ReturnType<Calls[K]>>,
) => void;
