import type { MessageSummary } from "@otter/client/mail/types";

export function rowKey(row: Pick<MessageSummary, "accountId" | "id">, fallback: string) {
  return JSON.stringify([row.accountId ?? fallback, row.id]);
}

export type RowSelection = {
  checked: ReadonlySet<string>;
  anchor: string | null;
  extent: string | null;
};

export function emptySelection(anchor: string | null = null): RowSelection {
  return { checked: new Set<string>(), anchor, extent: null };
}

export function toggleRow(selection: RowSelection, key: string, include?: string): RowSelection {
  const checked = new Set(selection.checked);
  if (!checked.size && include && include !== key) checked.add(include);
  if (!checked.delete(key)) checked.add(key);
  return { checked, anchor: key, extent: null };
}

export function selectRange(
  selection: RowSelection,
  keys: string[],
  selected: string | null,
  key: string,
): RowSelection {
  const anchor = selection.anchor ?? selected ?? key;
  const from = keys.indexOf(anchor);
  const to = keys.indexOf(key);
  if (from < 0 || to < 0) return toggleRow(selection, key);
  const checked = new Set(selection.checked);
  for (let i = Math.min(from, to); i <= Math.max(from, to); i++) checked.add(keys[i]);
  return { checked, anchor, extent: key };
}

export function extendRange(
  selection: RowSelection,
  keys: string[],
  selected: string | null,
  step: 1 | -1,
) {
  const anchor = (selection.checked.size ? selection.anchor : null) ?? selected;
  if (!anchor) return null;
  const from = keys.indexOf(anchor);
  if (from < 0) return null;
  const extent = selection.extent ? keys.indexOf(selection.extent) : -1;
  const to = (extent === -1 ? from : extent) + step;
  if (to < 0 || to >= keys.length) return selection;
  return {
    checked: new Set(keys.slice(Math.min(from, to), Math.max(from, to) + 1)),
    anchor,
    extent: keys[to],
  };
}

export function withoutRows(selection: RowSelection, hidden: ReadonlySet<string>): RowSelection {
  return {
    checked: new Set([...selection.checked].filter((key) => !hidden.has(key))),
    anchor: selection.anchor && hidden.has(selection.anchor) ? null : selection.anchor,
    extent: selection.extent && hidden.has(selection.extent) ? null : selection.extent,
  };
}

export function adjacentMessage(
  rows: MessageSummary[],
  selected: MessageSummary | null,
  focus: MessageSummary | null,
  step: 1 | -1,
  replies: (row: MessageSummary) => MessageSummary[],
): { row: MessageSummary; focus?: MessageSummary } | undefined {
  const index = selected ? rows.indexOf(selected) : -1;
  if (index < 0) return rows[0] && { row: rows[0] };
  const row = rows[index];
  const children = replies(row);
  const position = focus ? children.findIndex((m) => m.id === focus.id) : -1;
  if (position === 0 && step === -1) return { row };
  const child = children[position + step];
  if (child) return { row, focus: child };

  const next = rows[index + step];
  if (!next) return;
  return { row: next, focus: step === -1 ? replies(next).at(-1) : undefined };
}

export function selectedThreads(rows: MessageSummary[], fallback: string) {
  const byAccount = new Map<string, string[]>();
  for (const row of rows) {
    const owner = row.accountId ?? fallback;
    const ids = byAccount.get(owner) ?? [];
    ids.push(row.threadId || row.id);
    byAccount.set(owner, ids);
  }
  return byAccount;
}
