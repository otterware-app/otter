import { isLabVisible } from "@otter/client/flags";
import type { ExtensionCategory } from "@otter/contracts/extensions";
import { LAB_FLAGS, type FlagDefinition, type LabFlagId } from "@otter/contracts/flags";
import { errorReportsAvailable } from "../error-reports";
import { usageAvailable } from "../usage";
import { features } from "../features";
import { APP_PLATFORM, availableExtensions } from "../extensions/registry";
import {
  availableAppModules,
  isModuleSettingsPaneOn,
  settingsPaneModule,
} from "../modules/registry";
import { osNames } from "../os-names";
import { commandLabel, DEFAULT_KEYBINDINGS, KEYBINDING_COMMANDS } from "../keybindings/commands";
import type { AppSettingsPane, SettingsPane } from "../app-api";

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
}

const APP_PANE_LABELS: Readonly<Record<AppSettingsPane, string>> = {
  general: "General",
  accounts: "Accounts",
  appearance: "Appearance",
  keybindings: "Keybindings",
  modules: "Modules",
  labs: "Labs",
};

const isAppPane = (pane: SettingsPane): pane is AppSettingsPane =>
  Object.hasOwn(APP_PANE_LABELS, pane);

/** A pane's name: Settings' own, or its module's title. */
export function settingsPaneLabel(pane: SettingsPane): string {
  return isAppPane(pane)
    ? APP_PANE_LABELS[pane]
    : (settingsPaneModule(pane)?.manifest.title ?? pane);
}

/** Whether Settings has the pane now: its own always, a module's while the module is on. */
export function settingsPaneShown(pane: SettingsPane): boolean {
  return isAppPane(pane) || isModuleSettingsPaneOn(pane);
}

/** Where an extension's settings are found, by its category. */
const CATEGORY_PANE: Readonly<Record<ExtensionCategory, SettingsPane>> = {
  agent: "agents",
  integration: "accounts",
  connection: "accounts",
  mail: "mail",
  drive: "drive",
  accounting: "accounting",
};

export function keybindingSearchAnchorId(command: string) {
  return `keybinding-${command}`;
}

export function labSearchAnchorId(id: LabFlagId): `lab-${LabFlagId}` {
  return `lab-${id}`;
}

export function moduleSearchAnchorId(id: string): `module-${string}` {
  return `module-${id}`;
}

const KEYBINDING_SEARCH_ITEMS: ReadonlyArray<SettingsSearchItem> = KEYBINDING_COMMANDS.toSorted(
  (left, right) => commandLabel(left).localeCompare(commandLabel(right)),
).map((command) => ({
  id: keybindingSearchAnchorId(command),
  title: commandLabel(command),
  pane: "keybindings",
  searchTerms: [
    command,
    ...DEFAULT_KEYBINDINGS.filter((binding) => binding.command === command).map((b) => b.key),
  ],
  secondary: true,
}));

export const SETTINGS_SEARCH_ITEMS = [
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
    available: features.launchAtLogin,
    searchTerms: ["startup open automatically log in mac computer"],
  },
  {
    id: "dock-badge",
    title: "Show unread count on Dock icon",
    pane: "mail",
    available: features.dockBadge,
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
    id: "menu-bar",
    title: "Show Otter in the menu bar",
    pane: "general",
    available: features.menuBar,
    searchTerms: ["menubar status bar tray top of screen next meeting calendar itsycal notion"],
  },
  {
    id: "menu-bar-shortcut",
    title: "Open the menu bar",
    pane: "keybindings",
    available: features.menuBar,
    searchTerms: ["menu bar open hotkey global shortcut"],
  },
  {
    id: "menu-bar-next-meeting",
    title: "Next meeting",
    pane: "calendar",
    available: features.menuBar,
    searchTerms: ["menu bar status tray next meeting countdown upcoming notion"],
  },
  {
    id: "menu-bar-meeting-hours",
    title: "Show when the next meeting is within",
    pane: "calendar",
    available: features.menuBar,
    searchTerms: ["menu bar hide hours away next meeting soon 12 hours notion"],
  },
  {
    id: "menu-bar-icon",
    title: "Date icon",
    pane: "calendar",
    available: features.menuBar,
    searchTerms: ["menu bar tray outline filled none date square itsycal"],
  },
  {
    id: "menu-bar-month",
    title: "Show month in icon",
    pane: "calendar",
    available: features.menuBar,
    searchTerms: ["menu bar tray month name"],
  },
  {
    id: "menu-bar-weekday",
    title: "Show weekday in icon",
    pane: "calendar",
    available: features.menuBar,
    searchTerms: ["menu bar tray day of week name"],
  },
  {
    id: "menu-bar-clock",
    title: "Text beside the icon",
    pane: "calendar",
    available: features.menuBar,
    searchTerms: ["menu bar clock time date format pattern custom seconds"],
  },
  {
    id: "menu-bar-meeting-dot",
    title: "Meeting dot",
    pane: "calendar",
    available: features.menuBar,
    searchTerms: ["menu bar upcoming meeting call soon indicator"],
  },
  {
    id: "menu-bar-agenda-days",
    title: "Days in agenda",
    pane: "calendar",
    available: features.menuBar,
    searchTerms: ["menu bar agenda events list upcoming"],
  },
  {
    id: "menu-bar-chime",
    title: "Hourly chime",
    pane: "calendar",
    available: features.menuBar,
    searchTerms: ["menu bar sound every hour beep top of the hour"],
  },

  {
    id: "advance-direction",
    title: "After archive, delete, or move",
    pane: "mail",
    searchTerms: ["next previous message select auto advance"],
  },
  {
    id: "sign-in-codes",
    title: "Sign-in codes",
    pane: "mail",
    searchTerms: ["otp verification 2fa two factor one time password code copy mail features"],
  },
  {
    id: "calendar-invites",
    title: "Calendar invites",
    pane: "mail",
    searchTerms: ["rsvp ics invitation accept decline tentative meeting mail features"],
  },
  {
    id: "translation",
    title: "Translation",
    pane: "mail",
    available: features.translation,
    searchTerms: ["translate language foreign on device mail features"],
  },
  {
    id: "read-languages",
    title: "Languages I read",
    pane: "mail",
    available: features.translation,
    searchTerms: ["translation translate language foreign"],
  },
  {
    id: "auto-translate",
    title: "Translate automatically",
    pane: "mail",
    available: features.translation,
    searchTerms: ["translation language foreign auto"],
  },
  {
    id: "default-mail-app",
    title: "Default email app",
    pane: "mail",
    available: features.defaultMailApp,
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
    available: errorReportsAvailable,
    searchTerms: ["crash diagnostics sentry privacy telemetry bug"],
  },
  {
    id: "usage-analytics",
    title: "Share anonymous usage",
    pane: "general",
    available: usageAvailable,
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
    available: features.localAgents,
    searchTerms: ["agents cli claude codex runtime home config directory launch arguments"],
  },
  {
    id: "agent-access",
    title: "Access",
    pane: "agents",
    available: features.localAgents,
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
    available: features.localAgents,
    searchTerms: ["mcp server token connect claude code codex cursor external tools"],
  },
  {
    id: "browser-links",
    title: "Open links",
    pane: "browser",
    available: features.browser,
    searchTerms: ["links mail chat tab default browser safari chrome external"],
  },
  {
    id: "browser-solve-captchas",
    title: "Solve CAPTCHAs",
    pane: "browser",
    available: features.browser,
    searchTerms: ["captcha recaptcha hcaptcha robot agent challenge"],
  },
  {
    id: "browser-extensions-button",
    title: "Extensions button",
    pane: "browser",
    available: features.browser,
    searchTerms: ["toolbar puzzle pin extensions menu"],
  },
  {
    id: "browser-extensions",
    title: "Extensions",
    pane: "browser",
    available: features.browser,
    searchTerms: [
      "chrome web store add-ons plugins ad blocker password manager developer mode unpacked",
    ],
  },
  {
    id: "browser-import",
    title: "Import from another browser",
    pane: "browser",
    available: features.browser,
    searchTerms: ["import chrome arc brave edge cookies sign-ins logins extensions migrate"],
  },
  {
    id: "browser-data",
    title: "Clear browsing data",
    pane: "browser",
    available: features.browser,
    searchTerms: ["cookies cache site data sign out history"],
  },
] as const satisfies ReadonlyArray<SettingsSearchItem>;

export type SettingsSearchItemId = (typeof SETTINGS_SEARCH_ITEMS)[number]["id"];
export type DynamicSettingsSearchItemId = `lab-${LabFlagId}` | `module-${string}`;

const SEARCH_ITEMS_BY_ID = new Map<string, SettingsSearchItem>(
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

function normalizeSearchText(value: string): string {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

function labSearchItems(): SettingsSearchItem[] {
  return LAB_FLAGS.filter((flag) => {
    const { platforms } = flag as FlagDefinition;
    return isLabVisible(flag) && (!platforms || platforms.includes(APP_PLATFORM));
  }).map((flag) => ({
    id: labSearchAnchorId(flag.id),
    title: flag.title,
    pane: "labs",
    searchTerms: [flag.description, flag.stage, "labs experimental"],
  }));
}

function moduleSearchItems(): SettingsSearchItem[] {
  return availableAppModules().map(({ id, manifest }) => ({
    id: moduleSearchAnchorId(id),
    title: manifest.title,
    pane: "modules",
    searchTerms: [manifest.description, "module sidebar rail"],
  }));
}

function extensionSearchItems(): SettingsSearchItem[] {
  return availableExtensions()
    .filter(({ manifest }) => !SEARCH_ITEMS_BY_ID.has(manifest.id))
    .map(({ manifest }) => ({
      id: `extension-${manifest.id}`,
      title: manifest.name,
      pane: CATEGORY_PANE[manifest.category],
      // An agent's page is each agent's you add, not its kind's.
      ...(manifest.category === "agent" ? {} : { item: manifest.id }),
      searchTerms: [`${manifest.description} extension`],
    }));
}

export function searchSettings(
  query: string,
  items: ReadonlyArray<SettingsSearchItem> = [
    ...SETTINGS_SEARCH_ITEMS,
    ...moduleSearchItems(),
    ...labSearchItems(),
    ...extensionSearchItems(),
  ],
): ReadonlyArray<SettingsSearchItem> {
  const normalizedQuery = normalizeSearchText(query);
  if (normalizedQuery.length === 0) return [];
  const queryTokens = normalizedQuery.split(" ");

  return items
    .flatMap((item, index) => {
      if (item.available === false || !settingsPaneShown(item.pane)) return [];
      const title = normalizeSearchText(item.title);
      const fields = [
        title,
        normalizeSearchText(settingsPaneLabel(item.pane)),
        ...(item.searchTerms ?? []).map(normalizeSearchText),
      ];
      if (!queryTokens.every((token) => fields.some((field) => field.includes(token)))) return [];

      const exactPhraseField = fields.findIndex((field) => field.includes(normalizedQuery));
      const rank =
        title === normalizedQuery
          ? 5
          : title.startsWith(normalizedQuery)
            ? 4
            : title.includes(normalizedQuery)
              ? 3
              : queryTokens.every((token) => title.includes(token))
                ? 2
                : exactPhraseField >= 0
                  ? 1
                  : 0;
      return [{ item, index, rank }];
    })
    .toSorted(
      (left, right) =>
        Number(left.item.secondary ?? false) - Number(right.item.secondary ?? false) ||
        right.rank - left.rank ||
        left.index - right.index,
    )
    .map(({ item }) => item);
}
