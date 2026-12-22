import { ipc, listen } from "@otter/client/bridge";
import { followOtterAccount } from "@otter/client/otter-account";
import type { KeybindingsFile } from "@otter/contracts/operations";
import { createElement, useSyncExternalStore } from "react";
import {
  COMMAND_IDS,
  commandOf,
  isKeybindingCommand,
  labelMoveCommand,
  labelMoveName,
  type CommandRange,
  type KeybindingCommand,
} from "./commands";
import { normalizeKeys, shortcutText } from "./keys";

export type Keybinding = { command: KeybindingCommand; key: string };

type State = {
  owner: string | null | undefined;
  rules: Keybinding[];
  loaded: boolean;
};

const NO_KEYS = "";

export function defaultKeys(command: KeybindingCommand): string[] {
  return commandOf(command).keys.map((key) => normalizeKeys(key) ?? key);
}

export const keysOf = (rules: Keybinding[], command: KeybindingCommand): string[] =>
  rules.filter((rule) => rule.command === command).map((rule) => rule.key);

export function isCustomized(rules: Keybinding[], command: KeybindingCommand): boolean {
  const keys = keysOf(rules, command);
  const defaults = defaultKeys(command);
  return keys.length !== defaults.length || keys.some((key) => !defaults.includes(key));
}

/** Every command there is, with those the user made for labels. */
export const commandsWith = (rules: Keybinding[]): KeybindingCommand[] => [
  ...new Set([...COMMAND_IDS, ...rules.map((rule) => rule.command)]),
];

/** What's saved: every key of each command that was changed, or one empty key for none. */
function customRules(rules: Keybinding[]): Keybinding[] {
  return commandsWith(rules)
    .filter((command) => isCustomized(rules, command))
    .flatMap((command) => {
      const keys = keysOf(rules, command);
      return (keys.length ? keys : [NO_KEYS]).map((key) => ({ command, key }));
    });
}

/** In order of precedence, the last one winning a key: a chosen shortcut beats a default. */
export function withDefaults(saved: KeybindingsFile["rules"]): Keybinding[] {
  const custom = new Map<KeybindingCommand, Set<string>>();
  for (const { command, key } of saved ?? []) {
    if (!isKeybindingCommand(command)) continue;
    const normal = normalizeKeys(key);
    if (normal === null && key !== NO_KEYS) continue;
    const keys = custom.get(command) ?? new Set();
    custom.set(command, normal === null ? keys : keys.add(normal));
  }
  const defaults = COMMAND_IDS.filter((command) => !custom.has(command)).map(
    (command) => [command, defaultKeys(command)] as const,
  );
  return [...defaults, ...custom].flatMap(([command, keys]) =>
    [...keys].map((key) => ({ command, key })),
  );
}

const stateFor = (file: KeybindingsFile | null, owner?: string | null): State => ({
  owner,
  rules: withDefaults(file?.rules ?? null),
  loaded: file !== null,
});

let state: State = stateFor(null);
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

type Profile = {
  owner: string | null | undefined;
  user: string | undefined;
  version: number;
  reading?: Promise<void>;
  writing: boolean;
  refresh: boolean;
};

let profile: Profile | undefined;

async function load(current: Profile): Promise<void> {
  const version = ++current.version;
  current.refresh = false;
  try {
    const file = await ipc("keybindings:read", { owner: current.owner });
    if (profile !== current || current.version !== version) return;
    state = stateFor(file, current.owner);
    emit();
  } catch (error) {
    if (profile === current && current.version === version)
      console.warn("Couldn't load keybindings", error);
  }
}

let started = false;
function ensureStarted(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  followOtterAccount(({ user, accountDataId }) => {
    const owner = user ? accountDataId : null;
    if (profile && profile.owner === owner && profile.user === user?.id) return;
    profile = { owner, user: user?.id, version: 0, writing: false, refresh: false };
    state = stateFor(null, owner);
    profile.reading = load(profile);
    emit();
  });
  listen("keybindings:updated", () => {
    if (!profile) return;
    if (profile.writing) profile.refresh = true;
    else profile.reading = load(profile);
  });
}

export function captureKeybindingAccount() {
  ensureStarted();
  const current = profile;
  return () => current !== undefined && profile === current;
}

export function getKeybindings(): State {
  ensureStarted();
  return state;
}

function subscribe(listener: () => void): () => void {
  ensureStarted();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useKeybindingsState(): State {
  return useSyncExternalStore(subscribe, () => state);
}

const sameRule = (a: Keybinding, b: Keybinding) => a.command === b.command && a.key === b.key;

async function edit(change: (rules: Keybinding[]) => Keybinding[] | undefined): Promise<void> {
  ensureStarted();
  const current = profile;
  if (!current) throw new Error("Keyboard shortcuts are still loading.");
  if (!state.loaded) await current.reading;
  if (profile !== current) return;
  if (!state.loaded) throw new Error("Couldn’t load keyboard shortcuts.");
  const changed = change(state.rules);
  if (!changed) return;
  const rules = customRules(changed);

  const version = ++current.version;
  const latest = () => profile === current && current.version === version;
  current.writing = true;
  state = stateFor({ rules }, current.owner);
  emit();
  try {
    await ipc("keybindings:write", { rules, owner: current.owner });
  } catch (error) {
    if (!latest()) return;
    current.refresh = true;
    throw error;
  } finally {
    if (latest()) {
      current.writing = false;
      if (current.refresh) current.reading = load(current);
    }
  }
}

export function upsertKeybinding(rule: Keybinding, replace?: Keybinding): Promise<void> {
  const key = normalizeKeys(rule.key);
  if (key === null) return Promise.reject(new Error(`“${rule.key}” isn’t a shortcut.`));
  const next = { command: rule.command, key };
  return edit((rules) => [
    ...rules.filter((r) => !sameRule(r, next) && !(replace && sameRule(r, replace))),
    next,
  ]);
}

export function removeKeybinding(rule: Keybinding): Promise<void> {
  return edit((rules) => rules.filter((r) => !sameRule(r, rule)));
}

export function resetKeybinding(command: KeybindingCommand): Promise<void> {
  return edit((rules) => [
    ...rules.filter((rule) => rule.command !== command),
    ...defaultKeys(command).map((key) => ({ command, key })),
  ]);
}

export function renameLabelKeybindings(from: string, to: string): Promise<void> {
  return edit((rules) => {
    let changed = false;
    const renamed = rules.map((rule) => {
      const name = labelMoveName(rule.command);
      if (name === null || (name !== from && !name.startsWith(`${from}/`))) return rule;
      changed = true;
      return { ...rule, command: labelMoveCommand(to + name.slice(from.length)) };
    });
    return changed ? renamed : undefined;
  });
}

export function shortcutLabelFor(rules: Keybinding[], command: KeybindingCommand): string | null {
  const rule = rules.find((r) => r.command === command);
  return rule ? shortcutText(rule.key) : null;
}

/** "⌘1–9", or null once its keys no longer follow the digits. */
export function rangeShortcutLabel(rules: Keybinding[], { commands }: CommandRange): string | null {
  const first = keysOf(rules, commands[0])[0];
  const follows = commands.every((command, i) => {
    const keys = keysOf(rules, command);
    return keys.length === 1 && keys[0] === `${first?.slice(0, -1)}${i + 1}`;
  });
  return follows ? `${shortcutText(first)}–${commands.length}` : null;
}

export function useShortcutLabel(command: KeybindingCommand | undefined): string | undefined {
  const { rules } = useKeybindingsState();
  return command ? (shortcutLabelFor(rules, command) ?? undefined) : undefined;
}

export function ShortcutText({
  command,
  suffix,
  className,
}: {
  command: KeybindingCommand;
  suffix?: string;
  className?: string;
}) {
  const label = useShortcutLabel(command);
  if (!label) return null;
  return createElement("span", { className }, suffix ? `${label} ${suffix}` : label);
}
