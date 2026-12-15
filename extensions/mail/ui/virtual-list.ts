import { WORKSPACE_GAP } from "@otter/ui/lib/workspace";
import type { MessageSummary } from "../client/types.ts";
import { groupMessagesByDay, type MessageDay } from "../client/rows.ts";

import { rowKey } from "./list-selection";

export type ListEntry =
  | { kind: "day"; key: string; group: MessageDay; collapsed: boolean }
  | { kind: "message"; key: string; message: MessageSummary };

export function listEntries(
  messages: MessageSummary[],
  accountId: string,
  groupByDay: boolean,
  collapsedDays: ReadonlySet<number>,
) {
  const entry = (message: MessageSummary): ListEntry => ({
    kind: "message",
    key: rowKey(message, accountId),
    message,
  });
  if (!groupByDay) return { entries: messages.map(entry), visible: messages };
  const entries: ListEntry[] = [];
  const visible: MessageSummary[] = [];
  for (const group of groupMessagesByDay(messages)) {
    const collapsed = collapsedDays.has(group.day);
    entries.push({ kind: "day", key: "day:" + group.day, group, collapsed });
    if (collapsed) continue;
    for (const message of group.messages) {
      entries.push(entry(message));
      visible.push(message);
    }
  }
  return { entries, visible };
}

export function threadKey(row: MessageSummary, accountId: string) {
  return (row.accountId ?? accountId) + ":" + (row.threadId || row.id);
}

export function listOffsets(
  entries: ListEntry[],
  heights: ReadonlyMap<string, number>,
  fullWidth: boolean,
  expanded: ReadonlySet<string>,
  accountId: string,
) {
  const offsets = new Float64Array(entries.length + 1);
  const rowHeight = fullWidth ? 44 : 62 + 2 * WORKSPACE_GAP;
  entries.forEach((entry, index) => {
    const height =
      heights.get(entry.key) ??
      (entry.kind === "day"
        ? 32 + WORKSPACE_GAP
        : rowHeight + (expanded.has(threadKey(entry.message, accountId)) ? 140 : 0));
    offsets[index + 1] = offsets[index] + height;
  });
  return offsets;
}

const OVERSCAN_PX = 750;
export function visibleRange(top: number, height: number, offsets: Float64Array) {
  const n = offsets.length - 1;
  if (n <= 40) return { startIdx: 0, endIdx: n };
  const minY = Math.max(0, top - OVERSCAN_PX);
  const maxY = top + height + OVERSCAN_PX;
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid + 1]! < minY) lo = mid + 1;
    else hi = mid;
  }
  const start = lo;
  lo = start;
  hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid]! < maxY) lo = mid + 1;
    else hi = mid;
  }
  return { startIdx: start, endIdx: Math.min(n, Math.max(lo, start + 30)) };
}
