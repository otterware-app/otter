import type { Calls, Operations } from "./rpc/schema.ts";
import type { Account } from "./rpc/account.ts";
import type { Preferences, Keybindings } from "./rpc/support.ts";
import type { Settings } from "./rpc/settings.ts";
import type { Otter } from "./rpc/groups.ts";
import type { ConnectedAgents, Desktop } from "./rpc/desktop.ts";
import type { CatalogOperations } from "@otterware/sdk/host";
import type { ConnectionOperations } from "./connections.ts";
import type { ShellCalls } from "./shell.ts";
import type { SupportOperations, ErrorReportOperations } from "./support.ts";
import type { AgentOperations, ChatOperations } from "./agent-operations.ts";
import type { MailOperations, AttachmentFileParams } from "./mail-operations.ts";
import type { CalendarOperations } from "./calendar.ts";
export type { ConnectionOperations };

export type AccountOperations = Operations<typeof Account>;

/** A command's shortcut. An empty key means the command has none. */
export type KeybindingRule = { key: string; command: string };
export type KeybindingsFile = { rules: KeybindingRule[] | null };

export type SettingsOperations = Operations<typeof Settings>;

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

export type PreferenceOperations = Operations<typeof Preferences>;
export type KeybindingOperations = Operations<typeof Keybindings>;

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

export type DesktopBackendCalls = Calls<typeof ConnectedAgents> & Calls<typeof Desktop>;

export type ClientCalls = Calls<typeof Otter> &
  ShellCalls & {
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
