/** Where a command's keys work. `mail.message` is a part of `mail`: it needs both. */
const SCOPES = {
  global: { place: "Everywhere" },
  mail: { place: "Mail" },
  "mail.search": { place: "Mail", part: "in search results" },
  "mail.message": { place: "Mail", part: "in an open conversation", over: "mail.search" },
  "mail.selection": { place: "Mail", part: "with conversations selected", over: "mail.message" },
  composer: { place: "Mail", part: "while writing" },
  calendar: { place: "Calendar" },
  drive: { place: "Drive" },
  "drive.document": { place: "Drive", part: "in an open document" },
  agents: { place: "Agents" },
  "agents.scheduled": { place: "Agents", part: "in Scheduled" },
  chat: { place: "Agents", part: "in an open chat" },
  "chat.picker": { place: "Agents", part: "in the agent picker" },
  settings: { place: "Settings" },
} as const;

export type CommandScope = keyof typeof SCOPES;
export const COMMAND_SCOPES: Readonly<
  Record<
    CommandScope,
    {
      place: string;
      /** The part of the place it's limited to. */
      part?: string;
      /** Wins a key both have. */
      over?: CommandScope;
    }
  >
> = SCOPES;

export function scopeLabel(scope: CommandScope): string {
  const { place, part } = COMMAND_SCOPES[scope];
  return part ? `${place}, ${part}` : place;
}

/** The scopes of what the main pane shows. They stop when another pane has the keyboard. */
const MAIN_SCOPES = new Set(["mail", "calendar", "drive", "agents", "settings"]);

export const baseScope = (scope: CommandScope) => scope.split(".")[0] as CommandScope;
/** How far inside: a deeper scope wins a key it shares. */
export function scopeDepth(scope: CommandScope): number {
  if (scope === "global") return 0;
  const base = baseScope(scope);
  return scope === base ? 1 : 1 + scopeDepth(COMMAND_SCOPES[scope].over ?? base);
}
export const inMainPane = (scope: CommandScope) => MAIN_SCOPES.has(baseScope(scope));

export type Command = {
  name: string;
  scope: CommandScope;
  keys: readonly string[];
  /**
   * In a text field a command's keys belong to the field, unless it says otherwise: `chords` lets
   * Mod and Control combinations and Escape through, `always` lets every key through.
   */
  typing?: "chords" | "always";
  /** Also runs with a dialog or menu open. */
  overOverlays?: boolean;
};

const DIGITS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const;
type Digit = (typeof DIGITS)[number];

function numbered<P extends string>(prefix: P, command: (digit: Digit) => Command) {
  return Object.fromEntries(
    DIGITS.map((digit) => [`${prefix}.${digit}`, command(digit)]),
  ) as Record<`${P}.${Digit}`, Command>;
}

type Commands = Record<string, Command>;

const EVERYWHERE = {
  "commandPalette.toggle": {
    name: "Command palette",
    scope: "global",
    keys: ["Mod+K"],
    typing: "chords",
    overOverlays: true,
  },
  "keybindings.show": { name: "Shortcuts that work here", scope: "global", keys: ["?"] },
  ...numbered("mode.jump", (digit) => ({
    name: `Open module ${digit}`,
    scope: "global",
    keys: [`Alt+${digit}`],
  })),
  "sidebar.toggle": { name: "Show or hide the sidebar", scope: "global", keys: ["Mod+B"] },
  "agent.toggle": {
    name: "Show or hide the agent",
    scope: "global",
    keys: ["Mod+E"],
    typing: "chords",
  },
  "agent.newChat": {
    name: "New chat from anywhere",
    scope: "global",
    keys: ["Mod+Shift+O"],
    typing: "chords",
  },
  "agent.openWorkspace": {
    name: "Open the chat in Agents",
    scope: "global",
    keys: ["Mod+Shift+E"],
    typing: "chords",
  },
  "calendar.togglePanel": {
    name: "Show or hide the calendar panel",
    scope: "global",
    keys: ["Mod+Shift+C"],
    typing: "chords",
  },
  "browser.toggle": {
    name: "Show or hide the browser",
    scope: "global",
    keys: ["Mod+Shift+B"],
    typing: "chords",
  },
  "browser.fullView": {
    name: "Browser at full size",
    scope: "global",
    keys: ["Mod+Shift+F"],
    typing: "chords",
  },
  "browser.newTab": { name: "New tab", scope: "global", keys: ["Mod+T"], typing: "chords" },
  "tab.previous": {
    name: "Last used tab",
    scope: "global",
    keys: ["Control+Tab"],
    typing: "chords",
  },
  "tab.switchBack": {
    name: "Switch tabs backwards",
    scope: "global",
    keys: ["Control+Shift+Tab"],
    typing: "chords",
  },
} satisfies Commands;

const MAIL_NAVIGATE = {
  "list.next": { name: "Next conversation", scope: "mail", keys: ["J", "ArrowDown"] },
  "list.previous": { name: "Previous conversation", scope: "mail", keys: ["K", "ArrowUp"] },
  // The rows are buttons, which would keep Enter for the one last clicked.
  "list.open": { name: "Open conversation", scope: "mail", keys: ["Enter"], typing: "always" },
  "list.expandThread": { name: "Expand conversation", scope: "mail", keys: ["ArrowRight"] },
  "list.collapseThread": { name: "Collapse conversation", scope: "mail", keys: ["ArrowLeft"] },
  "list.extendSelectionDown": {
    name: "Extend selection down",
    scope: "mail",
    keys: ["Shift+ArrowDown"],
  },
  "list.extendSelectionUp": { name: "Extend selection up", scope: "mail", keys: ["Shift+ArrowUp"] },
  "list.clearSelection": { name: "Clear selection", scope: "mail.selection", keys: ["Escape"] },
  "search.focus": {
    name: "Search mail",
    scope: "mail",
    keys: ["/"],
    typing: "chords",
  },
  "list.filter": {
    name: "Filter the list",
    scope: "mail",
    keys: ["Mod+F", "Mod+Alt+F"],
    typing: "chords",
  },
  "search.exit": { name: "Clear or leave search", scope: "mail.search", keys: ["Escape"] },
  "go.inbox": { name: "Go to Inbox", scope: "mail", keys: ["G I"] },
  "go.sent": { name: "Go to Sent", scope: "mail", keys: ["G T"] },
  "go.starred": { name: "Go to Starred", scope: "mail", keys: ["G S"] },
  "go.drafts": { name: "Go to Drafts", scope: "mail", keys: [] },
  "go.allMail": { name: "Go to All Mail", scope: "mail", keys: [] },
  ...numbered("mailbox.jump", (digit) => ({
    name: `Open mailbox ${digit}`,
    scope: "mail",
    keys: [`Mod+${digit}`],
    typing: "chords",
  })),
} satisfies Commands;

const MAIL_ACT = {
  "message.archive": { name: "Archive", scope: "mail", keys: ["E"] },
  "message.trash": { name: "Move to Trash", scope: "mail", keys: ["#", "Backspace", "Delete"] },
  "message.junk": { name: "Mark as junk", scope: "mail", keys: ["!"] },
  "message.star": { name: "Star", scope: "mail", keys: ["S"] },
  "message.markRead": { name: "Mark as read", scope: "mail", keys: ["Shift+I"] },
  "message.markUnread": { name: "Mark as unread", scope: "mail", keys: ["Shift+U"] },
  "message.label": { name: "Label", scope: "mail", keys: ["L"] },
  "message.move": { name: "Move", scope: "mail", keys: ["V"] },
  "mail.undo": { name: "Undo", scope: "mail", keys: ["Z"] },
  "mail.redo": { name: "Redo", scope: "mail", keys: ["Shift+Z"] },
} satisfies Commands;

const MAIL_READ = {
  "message.close": { name: "Back to the list", scope: "mail.message", keys: ["U", "Escape"] },
  "message.reply": { name: "Reply", scope: "mail.message", keys: ["R"] },
  "message.replyAll": { name: "Reply all", scope: "mail.message", keys: ["A"] },
  "message.forward": { name: "Forward", scope: "mail.message", keys: ["F"] },
  "message.find": {
    name: "Find in conversation",
    scope: "mail.message",
    keys: ["Mod+F"],
    typing: "chords",
  },
  "message.translate": { name: "Translate", scope: "mail.message", keys: ["T"] },
} satisfies Commands;

const MAIL_WRITE = {
  "compose.new": { name: "New message", scope: "mail", keys: ["C"] },
  "composer.send": { name: "Send", scope: "composer", keys: ["Mod+Enter"], typing: "chords" },
} satisfies Commands;

const CALENDAR = {
  "calendar.next": { name: "Next day, week or month", scope: "calendar", keys: ["ArrowRight"] },
  "calendar.previous": {
    name: "Previous day, week or month",
    scope: "calendar",
    keys: ["ArrowLeft"],
  },
  "calendar.showTeammate": {
    name: "Show a teammate's calendar",
    scope: "calendar",
    keys: ["Mod+P"],
    typing: "chords",
  },
  "calendar.deleteEvent": {
    name: "Delete event",
    scope: "calendar",
    keys: ["Backspace", "Delete"],
  },
  "calendar.dismiss": {
    name: "Close event or hide teammates",
    scope: "calendar",
    keys: ["Escape"],
    typing: "chords",
  },
} satisfies Commands;

const DRIVE = {
  "drive.search": {
    name: "Search documents",
    scope: "drive",
    keys: ["/", "Mod+F"],
    typing: "chords",
  },
  "drive.back": { name: "Back to documents", scope: "drive.document", keys: ["Escape"] },
} satisfies Commands;

const AGENTS = {
  "agents.search": { name: "Search chats", scope: "agents", keys: ["/"] },
  "agents.find": { name: "Find in chat", scope: "agents", keys: ["Mod+F"], typing: "chords" },
  "chat.new": { name: "New chat", scope: "chat", keys: ["Mod+N"], typing: "chords" },
  "agent.settle": { name: "Settle chat", scope: "chat", keys: ["Mod+D"], typing: "chords" },
  "agentPicker.toggle": {
    name: "Choose agent",
    scope: "chat",
    keys: ["Mod+Shift+M"],
    typing: "chords",
    overOverlays: true,
  },
  ...numbered("agentPicker.jump", (digit) => ({
    name: `Pick agent ${digit}`,
    scope: "chat.picker",
    keys: [`Mod+${digit}`],
    typing: "chords",
    overOverlays: true,
  })),
  "composer.mode": {
    name: "Access mode",
    scope: "chat",
    keys: ["Mod+Shift+A"],
    typing: "chords",
    overOverlays: true,
  },
  "agent.sendQueuedNow": {
    name: "Send queued message now",
    scope: "chat",
    keys: ["Mod+Shift+Enter"],
    typing: "chords",
    overOverlays: true,
  },
  "agent.editQueued": {
    name: "Edit last queued message",
    scope: "chat",
    keys: ["Alt+ArrowUp"],
    typing: "always",
    overOverlays: true,
  },
  "scheduled.next": { name: "Next task", scope: "agents.scheduled", keys: ["ArrowDown"] },
  "scheduled.previous": { name: "Previous task", scope: "agents.scheduled", keys: ["ArrowUp"] },
  "scheduled.back": {
    name: "Show all tasks",
    scope: "agents.scheduled",
    keys: ["Escape"],
    typing: "chords",
  },
} satisfies Commands;

const SETTINGS = {
  "settings.search": {
    name: "Search settings",
    scope: "settings",
    keys: ["/", "Mod+F"],
    typing: "chords",
  },
} satisfies Commands;

const CATALOG = {
  ...EVERYWHERE,
  ...MAIL_NAVIGATE,
  ...MAIL_ACT,
  ...MAIL_READ,
  ...MAIL_WRITE,
  ...CALENDAR,
  ...DRIVE,
  ...AGENTS,
  ...SETTINGS,
};

export type CommandId = keyof typeof CATALOG;
export const COMMANDS: Readonly<Record<CommandId, Command>> = CATALOG;
export const COMMAND_IDS = Object.keys(CATALOG) as CommandId[];

const digits = <P extends string>(prefix: P) =>
  DIGITS.map((digit) => `${prefix}.${digit}` as const);
export const MAILBOX_JUMP_COMMANDS = digits("mailbox.jump");
export const MODE_JUMP_COMMANDS = digits("mode.jump");
export const AGENT_PICKER_JUMP_COMMANDS = digits("agentPicker.jump");

/** Commands listed as one: the same thing for each digit. */
export type CommandRange = { id: string; name: string; commands: readonly CommandId[] };
export const COMMAND_RANGES: readonly CommandRange[] = [
  { id: "mode.jump", name: "Open module 1–9", commands: MODE_JUMP_COMMANDS },
  { id: "mailbox.jump", name: "Open mailbox 1–9", commands: MAILBOX_JUMP_COMMANDS },
  { id: "agentPicker.jump", name: "Pick agent 1–9", commands: AGENT_PICKER_JUMP_COMMANDS },
];

export const rangeOf = (command: KeybindingCommand) =>
  COMMAND_RANGES.find(({ commands }) => commands.some((id) => id === command));

const LABEL_MOVE_PREFIX = "label.move:";

type LabelMoveCommand = `${typeof LABEL_MOVE_PREFIX}${string}`;

export type KeybindingCommand = CommandId | LabelMoveCommand;

export type CommandHandlerKey = CommandId | "label.move";

export function labelMoveCommand(labelName: string): LabelMoveCommand {
  return `${LABEL_MOVE_PREFIX}${labelName}`;
}

export function labelMoveName(command: string): string | null {
  if (!command.startsWith(LABEL_MOVE_PREFIX)) return null;
  const name = command.slice(LABEL_MOVE_PREFIX.length).trim();
  return name || null;
}

export function isKeybindingCommand(value: string): value is KeybindingCommand {
  return Object.hasOwn(COMMANDS, value) || labelMoveName(value) !== null;
}

export function commandOf(command: KeybindingCommand): Command {
  const label = labelMoveName(command);
  return label === null
    ? COMMANDS[command as CommandId]
    : { name: `Move to ${label}`, scope: "mail", keys: [] };
}

type CommandGroup = { title?: string; commands: KeybindingCommand[] };
export type CommandSection = { title: string; groups: CommandGroup[] };

const group = (commands: Commands, title?: string): CommandGroup => ({
  title,
  commands: Object.keys(commands) as CommandId[],
});

const SECTIONS: CommandSection[] = [
  { title: "Everywhere", groups: [group(EVERYWHERE)] },
  {
    title: "Mail",
    groups: [
      group(MAIL_NAVIGATE, "Navigate"),
      group(MAIL_ACT, "Act on conversations"),
      group(MAIL_READ, "Read and reply"),
      group(MAIL_WRITE, "Write"),
    ],
  },
  { title: "Calendar", groups: [group(CALENDAR)] },
  { title: "Drive", groups: [group(DRIVE)] },
  { title: "Agents", groups: [group(AGENTS)] },
  { title: "Settings", groups: [group(SETTINGS)] },
];

/** `commands` as they're listed, without the sections and groups that have none of them. */
export function sectionsOf(commands: readonly KeybindingCommand[]): CommandSection[] {
  const listedWith = (command: KeybindingCommand) =>
    labelMoveName(command) === null ? command : "message.move";
  return SECTIONS.map(({ title, groups }) => ({
    title,
    groups: groups
      .map((all) => ({
        ...all,
        commands: commands.filter((command) => all.commands.includes(listedWith(command))),
      }))
      .filter((some) => some.commands.length > 0),
  })).filter(({ groups }) => groups.length > 0);
}

/** A group's rows, with a range in the place of its commands. */
export const rowsOf = (commands: readonly KeybindingCommand[]) => [
  ...new Set(commands.map((command) => rangeOf(command) ?? command)),
];
