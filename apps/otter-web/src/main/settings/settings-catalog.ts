import type { BridgeFeatures } from "@otter/contracts";
import type { LabFlagId } from "@otter/contracts/flags";
import type { SettingsPane } from "../app-api";
import { COMMAND_IDS, commandOf, rowsOf, scopeLabel } from "../keybindings/commands";
import { osNames } from "../os-names";

export interface SettingsSearchItem {
  readonly id: string;
  readonly title: string;
  readonly pane: SettingsPane;
  readonly item?: string;
  readonly targetId?: string;
  readonly searchTerms?: ReadonlyArray<string>;
  /**
   * Sorts after every other match. Keybinding commands mirror rows on other
   * panes, so "notifications" still leads with Notifications, not a command.
   */
  readonly secondary?: boolean;
  readonly available?: boolean;
  readonly mailFeature?: string;
  readonly requires?: keyof BridgeFeatures | "errorReports" | "usage";
}

export function keybindingSearchAnchorId(command: string): `keybinding-${string}` {
  return `keybinding-${command}`;
}

export function labSearchAnchorId(id: LabFlagId): `lab-${LabFlagId}` {
  return `lab-${id}`;
}

export function moduleSearchAnchorId(id: string): `module-${string}` {
  return `module-${id}`;
}

const KEYBINDING_SEARCH_ITEMS = rowsOf(COMMAND_IDS).map((row) => {
  const { id, name, commands } =
    typeof row === "string" ? { id: row, name: commandOf(row).name, commands: [row] } : row;
  const definitions = commands.map(commandOf);
  return {
    id: keybindingSearchAnchorId(id),
    title: name,
    pane: "keybindings" as const,
    searchTerms: [id, scopeLabel(definitions[0].scope), ...definitions.flatMap(({ keys }) => keys)],
    secondary: true,
  };
});

export const SETTINGS_SEARCH_ITEMS = [
  {
    id: "extensions",
    title: "Extensions",
    pane: "extensions",
    searchTerms: ["catalog marketplace install installed uninstall permissions updates"],
  },
  {
    id: "todoist",
    title: "Todoist",
    pane: "accounts",
    item: "todoist",
    searchTerms: ["tasks projects due date priority API token connect disconnect"],
  },
  {
    id: "otter-drive",
    title: "Otter Drive",
    pane: "drive",
    searchTerms: ["artifacts files documents attachments save sign in organization"],
  },
  {
    id: "launch-at-login",
    title: "Launch at login",
    pane: "general",
    requires: "launchAtLogin",
    searchTerms: ["startup open automatically log in mac computer"],
  },
  {
    id: "dock-badge",
    title: "Show unread count on Dock icon",
    pane: "mail",
    requires: "dockBadge",
    searchTerms: ["badge number unread"],
  },
  {
    id: "sync-interval",
    title: "Check for new mail",
    pane: "mail",
    searchTerms: ["sync fetch refresh background interval cadence manually minutes seconds"],
  },
  {
    id: "notifications",
    title: "Notifications",
    pane: "mail",
    searchTerms: ["alerts new mail inbox only all off banner"],
  },
  {
    id: "calendar-week-start",
    title: "Start of week",
    pane: "appearance",
    searchTerms: ["first day week sunday monday saturday calendar"],
  },
  {
    id: "calendar-weekends",
    title: "Show weekends",
    pane: "appearance",
    searchTerms: ["saturday sunday work week weekdays calendar"],
  },
  {
    id: "calendar-week-numbers",
    title: "Show week numbers",
    pane: "appearance",
    searchTerms: ["week number iso w1 w52 calendar"],
  },
  {
    id: "calendar-declined",
    title: "Show declined events",
    pane: "appearance",
    searchTerms: ["declined invitations no rsvp hide calendar"],
  },
  {
    id: "calendar-reminders",
    title: "Event reminders",
    pane: "calendar",
    searchTerms: ["notifications alerts remind upcoming meeting before calendar join call"],
  },
  {
    id: "calendar-menu-bar",
    title: "Next meeting in the menu bar",
    pane: "calendar",
    searchTerms: ["menu bar status tray next meeting countdown join today upcoming"],
    requires: "menuBar",
  },
  {
    id: "calendar-menu-bar-hours",
    title: "Show when the next meeting is within",
    pane: "calendar",
    searchTerms: ["menu bar hide hours away next meeting soon 12 hours notion"],
    requires: "menuBar",
  },
  {
    id: "calendar-meetings",
    title: "Conferencing",
    pane: "calendar",
    searchTerms: ["google meet microsoft teams video call online meeting conference default"],
  },
  {
    id: "calendar-time-format",
    title: "Time format",
    pane: "appearance",
    searchTerms: ["12-hour 24-hour clock AM PM calendar"],
  },

  {
    id: "advance-direction",
    title: "After archive, delete, or move",
    pane: "mail",
    searchTerms: ["next previous message select auto advance"],
  },
  {
    id: "read-languages",
    title: "Languages I read",
    pane: "mail",
    mailFeature: "translation",
    searchTerms: ["translation translate language foreign"],
  },
  {
    id: "auto-translate",
    title: "Translate automatically",
    pane: "mail",
    mailFeature: "translation",
    searchTerms: ["translation language foreign auto"],
  },
  {
    id: "default-mail-app",
    title: "Default email app",
    pane: "mail",
    requires: "defaultMailApp",
    searchTerms: ["mailto links handler mac system"],
  },
  {
    id: "tour",
    title: "Tour",
    pane: "general",
    searchTerms: ["getting started walkthrough help onboarding"],
  },
  {
    id: "setup",
    title: "Setup",
    pane: "general",
    searchTerms: ["getting started onboarding run again wizard"],
  },
  {
    id: "updates",
    title: "Updates",
    pane: "general",
    searchTerms: ["version check restart to update release about channel stable nightly"],
  },
  {
    id: "send-feedback",
    title: "Send feedback",
    pane: "general",
    searchTerms: ["support report bug problem suggest feature help"],
  },
  {
    id: "error-reports",
    title: "Send error reports",
    pane: "general",
    requires: "errorReports",
    searchTerms: ["crash diagnostics sentry privacy telemetry bug"],
  },
  {
    id: "usage-analytics",
    title: "Share anonymous usage",
    pane: "general",
    requires: "usage",
    searchTerms: ["analytics telemetry statistics posthog privacy improve tracking"],
  },
  {
    id: "open-source-licenses",
    title: "Open-source licenses",
    pane: "general",
    searchTerms: ["third party notices credits acknowledgements attribution legal about"],
  },
  {
    id: "otter-account",
    title: "Otter account",
    pane: "accounts",
    item: "otter",
    searchTerms: ["sign in sign out profile sync devices realtime push"],
  },
  {
    id: "otter-services",
    title: "Services",
    pane: "accounts",
    item: "otter",
    searchTerms: ["otter sync drive realtime push every device"],
  },
  {
    id: "devices",
    title: "Devices",
    pane: "accounts",
    item: "otter",
    searchTerms: ["signed in sessions sign out computers phones"],
  },
  {
    id: "delete-otter-account",
    title: "Delete Otter account",
    pane: "accounts",
    item: "otter",
    searchTerms: ["remove close"],
  },
  {
    id: "color-scheme",
    title: "Color scheme",
    pane: "appearance",
    searchTerms: ["mode light dark system"],
  },
  {
    id: "themes",
    title: "Themes",
    pane: "appearance",
    searchTerms: ["colors palette look", "custom create duplicate import export"],
  },
  {
    id: "navigation-style",
    title: "Navigation style",
    pane: "appearance",
    searchTerms: [
      "modules module menu left rail sidebar switch hide title bar titlebar show workspace name label",
    ],
  },
  {
    id: "module-indicators",
    title: "Show module indicators",
    pane: "appearance",
    searchTerms: [
      "dots badges notifications unread mail agents approval rail menu switcher updates",
    ],
  },
  {
    id: "root-layout",
    title: "Root layout",
    pane: "appearance",
    searchTerms: ["inset edge to edge traditional flush window frame rounded corners panes"],
  },
  {
    id: "contrast",
    title: "Contrast",
    pane: "appearance",
    searchTerms: ["text borders legibility accessibility"],
  },
  {
    id: "glass-opacity",
    title: "Glass opacity",
    pane: "appearance",
    searchTerms: ["transparency blur translucent menus dialogs solid window liquid glass vibrancy"],
  },
  {
    id: "font-size",
    title: "Font size",
    pane: "appearance",
    searchTerms: ["text size bigger smaller zoom scale typography accessibility"],
  },
  {
    id: "mail-layout",
    title: "Mail layout",
    pane: "appearance",
    searchTerms: [
      "auto split view full inbox",
      "reading pane columns wide list layout automatic responsive narrow window",
    ],
  },
  {
    id: "reading-width",
    title: "Reading width",
    pane: "appearance",
    searchTerms: ["email thread message reader wide narrow full column space"],
  },
  {
    id: "group-messages-by-day",
    title: "Group messages by day",
    pane: "appearance",
    searchTerms: ["date separators today yesterday collapse expand sections inbox"],
  },
  {
    id: "sidebar-mailboxes",
    title: "Mailboxes in the sidebar",
    pane: "appearance",
    searchTerms: [
      "all mailboxes together one at a time switcher accounts every inbox sidebar order reorder drag",
    ],
  },
  {
    id: "unread-style",
    title: "Unread mail",
    pane: "appearance",
    searchTerms: ["unread new mail bold dot bar color blue shade gray read highlight stand out"],
  },
  {
    id: "full-width-rows",
    title: "Message rows",
    pane: "appearance",
    searchTerms: ["full-width rows dividers lines separators cards edge to edge compact list"],
  },
  {
    id: "open-messages-with-arrows",
    title: "Open messages with arrow keys",
    pane: "mail",
    searchTerms: ["keyboard navigation j k highlight selection enter reading pane preview"],
  },
  {
    id: "mark-read-delay",
    title: "Mark as read delay",
    pane: "mail",
    searchTerms: ["unread read timer seconds keyboard arrows preview browsing"],
  },
  {
    id: "panel-animations",
    title: "Panel animations",
    pane: "appearance",
    searchTerms: ["motion speed duration fast slow"],
  },
  {
    id: "keybindings",
    title: "Keybindings",
    pane: "keybindings",
    searchTerms: ["keyboard shortcuts hotkeys commands bindings"],
  },
  ...KEYBINDING_SEARCH_ITEMS,
  {
    id: "mailboxes",
    title: "Mailboxes",
    pane: "mail",
    searchTerms: [
      "sidebar accounts inboxes turn on off order reorder drag add custom combined unified all inboxes",
    ],
  },
  {
    id: "custom-mailbox",
    title: "Custom mailbox",
    pane: "mail",
    searchTerms: ["combined unified all inboxes group several mailboxes together views filters"],
  },
  {
    id: "connections",
    title: "Accounts",
    pane: "accounts",
    searchTerms: [
      "accounts connected sign in google gmail outlook microsoft icloud imap todoist otter drive add",
    ],
  },
  {
    id: "mailbox-status",
    title: "Sign-in status",
    pane: "accounts",
    searchTerms: ["sync now sign in again refresh password"],
  },
  {
    id: "mailbox-display-name",
    title: "Display name",
    pane: "accounts",
    searchTerms: ["account rename name sidebar"],
  },
  {
    id: "mailbox-color",
    title: "Mailbox color",
    pane: "accounts",
    searchTerms: ["account colour combined custom"],
  },
  {
    id: "mailbox-picture",
    title: "Picture",
    pane: "accounts",
    searchTerms: ["mailbox account picture photo avatar image profile icon"],
  },
  {
    id: "signature",
    title: "Signature",
    pane: "accounts",
    searchTerms: ["sign off footer replies forwards"],
  },
  {
    id: "account-services",
    title: "Services",
    pane: "accounts",
    searchTerms: [
      "mail calendar turn on off use permission allow sign in again scopes grant access",
    ],
  },
  {
    id: "send-as",
    title: "Send from",
    pane: "accounts",
    searchTerms: ["alias aliases addresses from custom domain icloud send mail as"],
  },
  {
    id: "own-mailbox",
    title: "Own mailbox",
    pane: "accounts",
    searchTerms: ["alias mailbox address tab inbox separate custom domain icloud filter"],
  },
  {
    id: "alias-mail-in-parent",
    title: "Their mail in the account's tab too",
    pane: "accounts",
    searchTerms: ["alias mailbox mail parent tab twice duplicate rest only icloud"],
  },
  {
    id: "alias-mailbox",
    title: "Address with its own mailbox",
    pane: "accounts",
    searchTerms: ["alias mailbox name color signature stop"],
  },
  {
    id: "remove-mailbox",
    title: "Remove account",
    pane: "accounts",
    searchTerms: ["delete mailbox sign out disconnect"],
  },

  {
    id: "add-agent",
    title: "Add agent",
    pane: "agents",
    searchTerms: [
      "agents new another add server gateway team claude codex hermes openclaw varys connect",
    ],
  },
  {
    id: "agent-providers",
    title: "New chats start with",
    pane: "agents",
    searchTerms: [
      "agents api key server model claude codex hermes openclaw varys enable turn on off default new chats",
    ],
  },
  {
    id: "agent-binary-path",
    title: "Binary path",
    pane: "agents",
    requires: "localAgents",
    searchTerms: ["agents cli claude codex runtime home config directory launch arguments"],
  },
  {
    id: "agent-access",
    title: "Access",
    pane: "agents",
    requires: "localAgents",
    searchTerms: ["agents permissions runtime mode full access supervised approvals"],
  },
  {
    id: "agent-models",
    title: "Models",
    pane: "agents",
    searchTerms: ["agents favorites hidden default model"],
  },
  {
    id: "hermes-connection",
    title: "Connection",
    pane: "agents",
    searchTerms: ["hermes base url api key server connect"],
  },
  {
    id: "hermes-deliveries",
    title: "Messages from Hermes",
    pane: "agents",
    searchTerms: ["hermes plugin platform channel cron scheduled deliver send_message notify"],
  },
  {
    id: "openclaw-connection",
    title: "Connection",
    pane: "agents",
    searchTerms: ["openclaw gateway address token connect pair approve device tailscale"],
  },
  {
    id: "openclaw-models",
    title: "Which models it uses",
    pane: "agents",
    searchTerms: [
      "openclaw model llm default agent primary gateway gpt claude fallback thinking reasoning effort fast mode utility name picture avatar rename",
    ],
  },
  {
    id: "openclaw-deliveries",
    title: "Messages from your agents",
    pane: "agents",
    searchTerms: ["openclaw channel cron scheduled job deliver announce notify approval inbox"],
  },
  {
    id: "varys-connection",
    title: "Connection",
    pane: "agents",
    searchTerms: ["varys pair pairing link app code connect grant tailscale"],
  },
  {
    id: "varys-deliveries",
    title: "Messages from varys",
    pane: "agents",
    searchTerms: ["varys relay push routine notify approval question"],
  },
  {
    id: "follow-up-behavior",
    title: "Follow-up behavior",
    pane: "agents",
    searchTerms: ["chat queue steer running agent"],
  },
  {
    id: "agent-notifications",
    title: "Agent notifications",
    pane: "agents",
    searchTerms: ["agent notifications alerts phone approval question finished quiet computer"],
  },
  {
    id: "auto-settle",
    title: "Auto-settle inactive chats",
    pane: "agents",
    searchTerms: ["settle settled inactive idle quiet days chats sidebar"],
  },
  {
    id: "connected-agents",
    title: `Agents on this ${osNames.computer}`,
    pane: "agents",
    requires: "localAgents",
    searchTerms: ["mcp server token connect claude code codex cursor external tools"],
  },
  {
    id: "browser-links",
    title: "Open links",
    pane: "browser",
    requires: "browser",
    searchTerms: ["links mail chat tab default browser safari chrome external"],
  },
  {
    id: "browser-solve-captchas",
    title: "Solve CAPTCHAs",
    pane: "browser",
    requires: "browser",
    searchTerms: ["captcha recaptcha hcaptcha robot agent challenge"],
  },
  {
    id: "browser-extensions-button",
    title: "Chrome extensions button",
    pane: "browser",
    requires: "browser",
    searchTerms: ["toolbar puzzle pin extensions menu"],
  },
  {
    id: "browser-extensions",
    title: "Chrome extensions",
    pane: "browser",
    requires: "browser",
    searchTerms: [
      "chrome web store add-ons plugins ad blocker password manager developer mode unpacked",
    ],
  },
  {
    id: "browser-import",
    title: "Import from another browser",
    pane: "browser",
    requires: "browser",
    searchTerms: ["import chrome arc brave edge cookies sign-ins logins extensions migrate"],
  },
  {
    id: "browser-data",
    title: "Clear browsing data",
    pane: "browser",
    requires: "browser",
    searchTerms: ["cookies cache site data sign out history"],
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;

export type SettingsSearchItemId = (typeof SETTINGS_SEARCH_ITEMS)[number]["id"];
export type DynamicSettingsSearchItemId = `lab-${LabFlagId}` | `module-${string}`;

export const SEARCH_ITEMS_BY_ID: ReadonlyMap<string, SettingsSearchItem> = new Map(
  SETTINGS_SEARCH_ITEMS.map((item) => [item.id, item]),
);

export function searchableSetting(id: SettingsSearchItemId): {
  readonly id: string;
  readonly title: string;
};
export function searchableSetting(id: DynamicSettingsSearchItemId): { readonly id: string };
export function searchableSetting(id: SettingsSearchItemId | DynamicSettingsSearchItemId): {
  readonly id: string;
  readonly title?: string;
} {
  const item = SEARCH_ITEMS_BY_ID.get(id);
  return item ? { id: item.id, title: item.title } : { id };
}
