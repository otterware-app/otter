import { undisturbed } from "@otter/runtime/sql-client";
import * as Effect from "effect/Effect";
import { withPendingLabelIds } from "./pending-label-writes.ts";
import { getDb, atomic } from "./database.ts";
import { type LabelCounts, addCounts, moveCounts } from "./counts.ts";
import { refreshThreads } from "./thread-index.ts";
import { recordDeleted } from "./deletions.ts";
import { readLabelState } from "./rows.ts";

export type HistoryOp =
  | { kind: "labelsAdded" | "labelsRemoved"; id: string; labelIds: string[] }
  | { kind: "deleted"; id: string };

/**
 * Applies one history-feed delta in a single transaction, the labels' counts moving with it.
 * Returns the ids that had label changes but aren't cached, so sync can fetch mail it missed.
 */
const writeHistory = Effect.fnUntraced(function* (
  accountId: string,
  ops: HistoryOp[],
  { counted = true, keepPending = false } = {},
) {
  const sql = yield* getDb;
  if (ops.length === 0) return { unknownIds: [], deletedIds: [] };

  const counts: LabelCounts = new Map();
  const unknown = new Set<string>();
  const prior = new Map<string, Set<string>>();
  const current = new Map<string, Set<string> | null>();
  const labelsOf = Effect.fnUntraced(function* (id: string) {
    if (!current.has(id)) {
      const [row] = yield* readLabelState(
        yield* sql`SELECT labelIds, unread FROM messages WHERE accountId = ${accountId} AND id = ${id}`,
      );
      const labels = row ? new Set(row.labelIds) : null;
      if (counted && row && labels) addCounts(counts, labels, row.unread === 1, -1);
      if (labels) prior.set(id, new Set(labels));
      current.set(id, labels);
    }
    return current.get(id) ?? null;
  });
  const change = Effect.fnUntraced(function* (id: string, labelIds: string[], add: boolean) {
    const labels = yield* labelsOf(id);
    if (!labels) {
      unknown.add(id);
      return;
    }
    for (const lid of labelIds) {
      if (add) labels.add(lid);
      else labels.delete(lid);
    }
  });

  const deletedIds = new Set<string>();

  for (const op of ops) {
    if (op.kind !== "deleted") {
      yield* change(op.id, op.labelIds, op.kind === "labelsAdded");
      continue;
    }
    deletedIds.add(op.id);
    unknown.delete(op.id);
    if (!(yield* labelsOf(op.id))) continue;
    yield* sql`DELETE FROM messages WHERE accountId = ${accountId} AND id = ${op.id}`;
    yield* sql`DELETE FROM message_labels WHERE accountId = ${accountId} AND messageId = ${op.id}`;
    current.set(op.id, null);
  }
  for (const [id, labels] of current) {
    if (!labels) continue;
    const before = prior.get(id)!;
    const next = keepPending ? withPendingLabelIds(accountId, id, [...labels]) : [...labels];
    const after = new Set(next);
    for (const lid of before)
      if (!after.has(lid))
        yield* sql`DELETE FROM message_labels WHERE accountId = ${accountId} AND messageId = ${id} AND labelId = ${lid}`;
    for (const lid of after)
      if (!before.has(lid))
        yield* sql`INSERT OR IGNORE INTO message_labels (accountId, messageId, labelId) VALUES (${accountId}, ${id}, ${lid})`;
    const unread = after.has("UNREAD");
    yield* sql`UPDATE messages SET labelIds = ${JSON.stringify(next)}, unread = ${unread ? 1 : 0}, starred = ${after.has("STARRED") ? 1 : 0} WHERE accountId = ${accountId} AND id = ${id}`;
    if (counted) addCounts(counts, after, unread, 1);
  }
  if (counted) yield* moveCounts(accountId, counts);
  yield* refreshThreads(sql);

  return { unknownIds: [...unknown], deletedIds: [...deletedIds] };
}, atomic);

export const applyHistoryChanges = Effect.fnUntraced(function* (
  ...args: Parameters<typeof writeHistory>
) {
  const { unknownIds, deletedIds } = yield* writeHistory(...args);
  recordDeleted(args[0], deletedIds);
  return { unknownIds };
}, undisturbed);
