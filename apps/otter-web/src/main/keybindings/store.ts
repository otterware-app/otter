import { ipc, listen } from "@otter/client/bridge";
import { followOtterAccount } from "@otter/client/otter-account";
import type { KeybindingsFile } from "@otter/contracts/operations";
import { createElement, useSyncExternalStore } from "react";
import {
  DEFAULT_KEYBINDINGS,
  isKeybindingCommand,
  labelMoveCommand,
  labelMoveName,
  type KeybindingCommand,
  type KeybindingRule,
} from "./commands";
import {
  formatShortcut,
  normalizeKey,
  normalizeWhen,
  parseShortcut,
  parseWhen,
  type Shortcut,
  type WhenNode,
} from "./keys";

export type ResolvedKeybinding = {
  rule: KeybindingRule;
  shortcut: Shortcut;
  whenAst?: WhenNode;
};

type State = {
  owner: string | null | undefined;
  rules: KeybindingRule[];
  resolved: ResolvedKeybinding[];
  loaded: boolean;
};

function resolve(rules: KeybindingRule[]): ResolvedKeybinding[] {
  const out: ResolvedKeybinding[] = [];
  for (const rule of rules) {
    const shortcut = parseShortcut(rule.key);
    if (!shortcut) continue;
    if (rule.when) {
      const whenAst = parseWhen(rule.when);
      if (!whenAst) continue;
      out.push({ rule, shortcut, whenAst });
    } else {
      out.push({ rule, shortcut });
    }
  }
  return out;
}

export function mergeWithDefaults(custom: KeybindingRule[]): KeybindingRule[] {
  const overridden = new Set(custom.map((r) => r.command));
  return [...DEFAULT_KEYBINDINGS.filter((r) => !overridden.has(r.command)), ...custom];
}

function stateFor(file: KeybindingsFile | null, owner?: string | null): State {
  const custom: KeybindingRule[] = [];
  for (const entry of file?.rules ?? []) {
    if (!isKeybindingCommand(entry.command)) continue;
    const rule: KeybindingRule = { key: entry.key, command: entry.command };
    if (entry.when) rule.when = entry.when;
    custom.push(rule);
  }
  const rules = mergeWithDefaults(custom);
  return { owner, rules, resolved: resolve(rules), loaded: file !== null };
}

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

const sameRule = (a: KeybindingRule, b: KeybindingRule) =>
  a.command === b.command &&
  normalizeKey(a.key) === normalizeKey(b.key) &&
  normalizeWhen(a.when) === normalizeWhen(b.when);

async function edit(
  change: (rules: KeybindingRule[]) => KeybindingRule[] | undefined,
): Promise<void> {
  ensureStarted();
  const current = profile;
  if (!current) throw new Error("Keyboard shortcuts are still loading.");
  if (!state.loaded) await current.reading;
  if (profile !== current) return;
  if (!state.loaded) throw new Error("Couldn’t load keyboard shortcuts.");
  const rules = change(state.rules);
  if (!rules) return;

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

export function upsertKeybinding(rule: KeybindingRule, replace?: KeybindingRule): Promise<void> {
  const clean: KeybindingRule = { key: rule.key.trim(), command: rule.command };
  if (rule.when?.trim()) clean.when = rule.when.trim();
  return edit((rules) => {
    const kept = rules.filter((r) => !sameRule(r, clean) && !(replace && sameRule(r, replace)));
    return [...kept, clean];
  });
}

export function removeKeybinding(rule: KeybindingRule): Promise<void> {
  return edit((rules) => rules.filter((r) => !sameRule(r, rule)));
}

export function resetKeybinding(command: KeybindingCommand): Promise<void> {
  return edit((rules) => rules.filter((rule) => rule.command !== command));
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

export function isDefaultRule(rule: KeybindingRule): boolean {
  return DEFAULT_KEYBINDINGS.some((d) => sameRule(d, rule));
}

export function shortcutLabelFor(
  resolved: ResolvedKeybinding[],
  command: KeybindingCommand,
): string | null {
  const hit = resolved.find((r) => r.rule.command === command);
  return hit ? formatShortcut(hit.shortcut) : null;
}

export function useShortcutLabel(command: KeybindingCommand | undefined): string | undefined {
  const { resolved } = useKeybindingsState();
  return command ? (shortcutLabelFor(resolved, command) ?? undefined) : undefined;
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
