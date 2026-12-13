import { withPendingLabelIds } from "./pending-label-writes.ts";
import { getDb } from "./database.ts";
import { type LabelCounts, addCounts, moveCounts } from "./counts.ts";
import { parseLabelIds } from "./rows.ts";
import { refreshThreads } from "./thread-index.ts";
import { recordDeleted } from "./deletions.ts";

export type HistoryOp =
  | { kind: "labelsAdded" | "labelsRemoved"; id: string; labelIds: string[] }
  | { kind: "deleted"; id: string };

/**
 * Applies one history-feed delta in a single transaction, the labels' counts moving with it.
 * Returns the ids that had label changes but aren't cached, so sync can fetch mail it missed.
 */
export function applyHistoryChanges(
  accountId: string,
  ops: HistoryOp[],
  { counted = true, keepPending = false } = {},
): { unknownIds: string[] } {
  if (ops.length === 0) return { unknownIds: [] };
  const d = getDb();
  const selectLabels = d.prepare(
    "SELECT labelIds, unread FROM messages WHERE accountId = ? AND id = ?",
  );
  const delMsg = d.prepare("DELETE FROM messages WHERE accountId = ? AND id = ?");
  const delAllLabels = d.prepare(
    "DELETE FROM message_labels WHERE accountId = ? AND messageId = ?",
  );
  const delLabel = d.prepare(
    "DELETE FROM message_labels WHERE accountId = ? AND messageId = ? AND labelId = ?",
  );
  const insLabel = d.prepare(
    "INSERT OR IGNORE INTO message_labels (accountId, messageId, labelId) VALUES (?, ?, ?)",
  );
  const setLabels = d.prepare(
    "UPDATE messages SET labelIds = ?, unread = ?, starred = ? WHERE accountId = ? AND id = ?",
  );

  const counts: LabelCounts = new Map();
  const unknown = new Set<string>();
  const prior = new Map<string, Set<string>>();
  const current = new Map<string, Set<string> | null>();
  const labelsOf = (id: string): Set<string> | null => {
    if (!current.has(id)) {
      const row = selectLabels.get(accountId, id) as unknown as
        | { labelIds: string; unread: number }
        | undefined;
      const labels = row ? new Set(parseLabelIds(row.labelIds)) : null;
      if (counted && row && labels) addCounts(counts, labels, row.unread === 1, -1);
      if (labels) prior.set(id, new Set(labels));
      current.set(id, labels);
    }
    return current.get(id) ?? null;
  };
  const change = (id: string, labelIds: string[], add: boolean) => {
    const labels = labelsOf(id);
    if (!labels) {
      unknown.add(id);
      return;
    }
    for (const lid of labelIds) {
      if (add) labels.add(lid);
      else labels.delete(lid);
    }
  };

  const deletedIds = new Set<string>();
  d.exec("BEGIN");
  try {
    for (const op of ops) {
      if (op.kind !== "deleted") {
        change(op.id, op.labelIds, op.kind === "labelsAdded");
        continue;
      }
      deletedIds.add(op.id);
      unknown.delete(op.id);
      if (!labelsOf(op.id)) continue;
      delMsg.run(accountId, op.id);
      delAllLabels.run(accountId, op.id);
      current.set(op.id, null);
    }
    for (const [id, labels] of current) {
      if (!labels) continue;
      const before = prior.get(id)!;
      const next = keepPending ? withPendingLabelIds(accountId, id, [...labels]) : [...labels];
      const after = new Set(next);
      for (const lid of before) if (!after.has(lid)) delLabel.run(accountId, id, lid);
      for (const lid of after) if (!before.has(lid)) insLabel.run(accountId, id, lid);
      const unread = after.has("UNREAD");
      setLabels.run(
        JSON.stringify(next),
        unread ? 1 : 0,
        after.has("STARRED") ? 1 : 0,
        accountId,
        id,
      );
      if (counted) addCounts(counts, after, unread, 1);
    }
    if (counted) moveCounts(accountId, counts);
    refreshThreads(d);
    d.exec("COMMIT");
  } catch (err) {
    d.exec("ROLLBACK");
    throw err;
  }

  if (deletedIds.size > 0) recordDeleted(accountId, [...deletedIds]);
  return { unknownIds: [...unknown] };
}
