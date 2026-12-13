import type { MessageSummary } from "@otter/client/mail/types";
import { dayKey } from "@otter/client/mail/format";

export const isDraft = (m: MessageSummary) => m.labelIds.includes("DRAFT");
export const inTrash = (m: MessageSummary) => m.labelIds.includes("TRASH");

export function conversationRows(
  message: MessageSummary,
  thread: MessageSummary[],
  options: { single: boolean; listLabelId: string | null; showDeleted: boolean },
) {
  const { single, listLabelId, showDeleted } = options;
  // Trashed drafts have been discarded. A search can still open a deleted message directly.
  const kept = thread.filter((row) => !(isDraft(row) && inTrash(row)));
  const hideTrash = !showDeleted && listLabelId !== "TRASH" && kept.some((row) => !inTrash(row));
  const shown = hideTrash
    ? kept.filter((row) => !inTrash(row) || (row.id === message.id && !listLabelId))
    : kept;
  const rows = !single && shown.length > 0 ? shown : [message];
  const isThread = !single && thread.length > 1;
  return {
    isThread,
    rows,
    deletedCount: kept.length - shown.length,
    lastRow: rows.findLast((row) => !isDraft(row)) ?? rows[rows.length - 1],
    subject:
      (isThread ? thread.find((row) => !isDraft(row))?.subject : null) || message.subject || "",
    labelIds: [...new Set(rows.flatMap((row) => row.labelIds))],
    isTrashed: inTrash(message) && (listLabelId === "TRASH" || rows.every(inTrash)),
    isUnread: isThread ? thread.some((row) => row.unread) : message.unread,
    isFlagged: rows.some((row) => row.labelIds.includes("STARRED")),
  };
}

export function leavesList(
  row: MessageSummary,
  thread: MessageSummary[],
  listLabelId: string | null,
  onlyVisibleRow: boolean,
) {
  if (!listLabelId || !row.labelIds.includes(listLabelId)) return onlyVisibleRow;
  return !thread.some(
    (other) => other.id !== row.id && other.labelIds.includes(listLabelId) && !inTrash(other),
  );
}

export function initiallyExpanded(rows: MessageSummary[], selectedId?: string) {
  const expanded = new Set<string>();
  if (selectedId) {
    expanded.add(selectedId);
    for (const row of rows) if (row.unread) expanded.add(row.id);
  }
  const last = rows.at(-1);
  if (last) expanded.add(last.id);
  return expanded;
}

type Segment =
  | { kind: "day"; timestamp: number }
  | { kind: "open"; message: MessageSummary }
  | { kind: "closed"; messages: MessageSummary[] };

export function conversationSegments(
  rows: MessageSummary[],
  expanded: ReadonlySet<string>,
  alwaysOpenSingle: boolean,
) {
  const segments: Segment[] = [];
  rows.forEach((message, index) => {
    const prev = rows[index - 1];
    if (!prev || dayKey(prev.date) !== dayKey(message.date)) {
      segments.push({ kind: "day", timestamp: message.date });
    }
    const last = segments.at(-1);
    if (expanded.has(message.id) || (alwaysOpenSingle && rows.length === 1)) {
      segments.push({ kind: "open", message });
    } else if (last?.kind === "closed") {
      last.messages.push(message);
    } else {
      segments.push({ kind: "closed", messages: [message] });
    }
  });
  return segments;
}
