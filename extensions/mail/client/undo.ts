import { track } from "@otter/client/usage";
import type { ModifyMessageParams, ModifyThreadParams } from "./api.ts";

// A newer action on the same message retires older undo entries, which would restore obsolete state.
export type UndoAction =
  | { kind: "modifyMessage"; params: ModifyMessageParams }
  | { kind: "modifyThread"; params: ModifyThreadParams }
  | { kind: "untrashThread"; params: { accountId: string; threadId: string } }
  | { kind: "untrashMessage"; params: { accountId: string; messageId: string } }
  /** Only as redos: trashing again what an undo brought back. */
  | { kind: "trashThread"; params: { accountId: string; threadId: string } }
  | { kind: "trashMessage"; params: { accountId: string; messageId: string } }
  | { kind: "callback"; run: () => void }
  | { kind: "batch"; actions: UndoAction[] };

export type ActionSummary = {
  kind?: "archive" | "trash";
  verb: string;
  suffix?: string;
  noun: "conversation" | "message";
};

const history: UndoAction[] = [];
const redos: UndoAction[] = [];
const HISTORY_LIMIT = 20;

type ActionListener = (title: string, action: UndoAction, kind: ActionSummary["kind"]) => void;
const listeners = new Set<ActionListener>();

export function onUndoableAction(listener: ActionListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function titleFor(summaries: ActionSummary[]): string {
  const [first] = summaries;
  const suffix = first.suffix ?? "";
  if (summaries.length === 1) return `${first.verb}${suffix}`;
  const same = summaries.every(
    (s) => s.verb === first.verb && (s.suffix ?? "") === suffix && s.noun === first.noun,
  );
  if (!same) return `Changed ${summaries.length} items`;
  return `${first.verb} ${summaries.length} ${first.noun}s${suffix}`;
}

/**
 * A bulk action registers one undo per row (from each mutation's onMutate,
 * which runs asynchronously); a group collects the next `size` registrations
 * into a single batch so z restores the whole selection. The timeout commits
 * whatever arrived if some row never registers (e.g. its mutation failed early).
 */
let group: {
  remaining: number;
  entries: { action: UndoAction; summary?: ActionSummary }[];
  timer: ReturnType<typeof setTimeout>;
} | null = null;

function announce(action: UndoAction, summaries: ActionSummary[]): void {
  if (summaries.length === 0) return;
  const title = titleFor(summaries);
  const kind = summaries.every((s) => s.kind === summaries[0].kind) ? summaries[0].kind : undefined;
  for (const listener of listeners) listener(title, action, kind);
}

function targets(action: UndoAction): string[] {
  switch (action.kind) {
    case "modifyThread":
    case "untrashThread":
    case "trashThread":
      return [`${action.params.accountId}/thread/${action.params.threadId}`];
    case "modifyMessage":
    case "untrashMessage":
    case "trashMessage":
      return [`${action.params.accountId}/message/${action.params.messageId}`];
    case "callback":
      return [];
    case "batch":
      return action.actions.flatMap(targets);
  }
}

/** Retires older undos and redos of anything `action` touches: whole actions,
    or a batch's rows (so a bulk undo still restores the rest). */
function retire(action: UndoAction): void {
  const touched = new Set(targets(action));
  if (touched.size === 0) return;
  retireWhere((a) => targets(a).some((t) => touched.has(t)));
}

export function forgetMailboxActions(changed: ReadonlySet<string>) {
  const stale = (a: UndoAction) => "params" in a && changed.has(a.params.accountId);
  if (group) group.entries = group.entries.filter(({ action }) => !stale(action));
  retireWhere(stale);
}

function retireWhere(stale: (action: UndoAction) => boolean) {
  for (const list of [history, redos]) {
    for (let i = list.length - 1; i >= 0; i--) {
      const entry = list[i];
      if (entry.kind === "batch") entry.actions = entry.actions.filter((a) => !stale(a));
      if (entry.kind === "batch" ? entry.actions.length === 0 : stale(entry)) list.splice(i, 1);
    }
  }
}

function push(action: UndoAction): void {
  retire(action);
  history.push(action);
  if (history.length > HISTORY_LIMIT) history.shift();
}

/** The action an undo took back, to run again; null for what can't be redone
    (a send held back reopened its draft). */
function inverse(action: UndoAction, current?: (id: string) => boolean): UndoAction | null {
  if ("params" in action && current && !current(action.params.accountId)) return null;
  switch (action.kind) {
    case "modifyThread":
    case "modifyMessage": {
      const { addLabelIds, removeLabelIds, ...rest } = action.params;
      return {
        ...action,
        params: { ...rest, addLabelIds: removeLabelIds, removeLabelIds: addLabelIds },
      } as UndoAction;
    }
    case "untrashThread":
      return { kind: "trashThread", params: action.params };
    case "untrashMessage":
      return { kind: "trashMessage", params: action.params };
    case "trashThread":
      return { kind: "untrashThread", params: action.params };
    case "trashMessage":
      return { kind: "untrashMessage", params: action.params };
    case "callback":
      return null;
    case "batch": {
      const actions = action.actions
        .map((entry) => inverse(entry, current))
        .filter((a) => a !== null);
      return actions.length > 0 ? { kind: "batch", actions } : null;
    }
  }
}

function commitGroup(): void {
  if (!group) return;
  clearTimeout(group.timer);
  const { entries } = group;
  group = null;
  const actions = entries.map((row) => row.action);
  const summaries = entries.flatMap((row) => (row.summary ? [row.summary] : []));
  if (actions.length === 0) return;
  const action: UndoAction = actions.length === 1 ? actions[0] : { kind: "batch", actions };
  push(action);
  announce(action, summaries);
}

export function beginUndoGroup(size: number): void {
  commitGroup();
  if (size > 1) {
    group = {
      remaining: size,
      entries: [],
      timer: setTimeout(commitGroup, 2000),
    };
  }
}

/** Registers an action's inverse. `summary` = announce it (omitted when the
    action is itself an undo, or shouldn't show a toast). */
export function registerUndo(action: UndoAction, summary?: ActionSummary): void {
  if (group) {
    group.entries.push({ action, summary });
    if (--group.remaining <= 0) commitGroup();
    return;
  }
  push(action);
  if (summary) announce(action, [summary]);
}

export function clearUndo(): void {
  if (group) clearTimeout(group.timer);
  group = null;
  history.length = 0;
  redos.length = 0;
}

/** Whether it was still there to forget. */
export function forgetUndo(action: UndoAction): boolean {
  if (group) {
    const index = group.entries.findIndex((entry) => entry.action === action);
    if (index >= 0) {
      group.entries.splice(index, 1);
      return true;
    }
  }
  for (const entry of history) {
    if (entry === action) {
      history.splice(history.indexOf(entry), 1);
      return true;
    }
    if (entry.kind !== "batch") continue;
    const index = entry.actions.indexOf(action);
    if (index < 0) continue;
    entry.actions.splice(index, 1);
    if (entry.actions.length === 0) history.splice(history.indexOf(entry), 1);
    return true;
  }
  return false;
}

export function takeUndo(action?: UndoAction): UndoAction | null {
  const i = action ? history.indexOf(action) : history.length - 1;
  if (i === -1) return null;
  track("undo");
  return history.splice(i, 1)[0];
}

export function registerRedo(undone: UndoAction, current?: (id: string) => boolean): void {
  const action = inverse(undone, current);
  if (!action) return;
  redos.push(action);
  if (redos.length > HISTORY_LIMIT) redos.shift();
}

export function takeRedo(): UndoAction | null {
  return redos.pop() ?? null;
}

/** Auto-mark-read (and ⇧I) shouldn't clobber the undo slot. */
export function isPureMarkRead(addLabelIds?: string[], removeLabelIds?: string[]): boolean {
  return (
    (addLabelIds == null || addLabelIds.length === 0) &&
    removeLabelIds?.length === 1 &&
    removeLabelIds[0] === "UNREAD"
  );
}

// Undo must not create another history entry. TanStack passes the same variables to onMutate.
const quiet = new WeakSet<object>();

export function quietParams<T extends object>(params: T): T {
  const copy = { ...params };
  quiet.add(copy);
  return copy;
}

export function isQuiet(params: object): boolean {
  return quiet.has(params);
}
