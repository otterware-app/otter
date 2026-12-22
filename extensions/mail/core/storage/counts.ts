import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import type { MessageSummary } from "@otter/contracts/mail-model";
import { getDb, atomic } from "./database.ts";
import { NOT_SPAM_TRASH } from "./scope.ts";
import { readIds, isLabel, jsonList } from "./rows.ts";

const readCountedMessages = S.decodeUnknownEffect(
  S.Array(S.Struct({ id: S.String, labelIds: jsonList, unread: S.Number })),
);
const readLabelCounts = S.decodeUnknownEffect(
  S.Array(S.Struct({ labelId: S.String, total: S.Number, unread: S.NullOr(S.Number) })),
);

export const countedRows = Effect.fnUntraced(function* (
  accountId: string,
  messages: MessageSummary[],
) {
  const sql = yield* getDb;
  const rows = new Map<string, { labelIds: string[]; unread: boolean }>();
  for (let i = 0; i < messages.length; i += 500) {
    const chunk = messages.slice(i, i + 500).map((m) => m.id);
    const found = yield* readCountedMessages(
      yield* sql`SELECT id, labelIds, unread FROM messages WHERE accountId = ${accountId} AND ${sql.in("id", chunk)}`,
    );
    for (const r of found) {
      rows.set(r.id, { labelIds: r.labelIds.filter(isLabel), unread: r.unread === 1 });
    }
  }
  return rows;
});

export type LabelCounts = Map<string, { total: number; unread: number }>;

/** What a message adds to its labels' counts, as `countLabel` counts: mail in Spam or Trash only to those. */
export function addCounts(
  counts: LabelCounts,
  labelIds: Iterable<string>,
  unread: boolean,
  sign: 1 | -1,
): void {
  const labels = new Set(labelIds);
  const binned = labels.has("SPAM") || labels.has("TRASH");
  for (const id of labels) {
    if (binned && id !== "SPAM" && id !== "TRASH") continue;
    const count = counts.get(id) ?? { total: 0, unread: 0 };
    count.total += sign;
    if (unread) count.unread += sign;
    counts.set(id, count);
  }
}

/**
 * Moves the labels' counts by what a change did, in its transaction: recounting a label whole
 * walks all its mail (tens of milliseconds for a category at 50,000 messages). A label still
 * without counts is counted whole.
 */
export const moveCounts = Effect.fnUntraced(function* (accountId: string, counts: LabelCounts) {
  const sql = yield* getDb;
  const moved = [...counts].filter(([, c]) => c.total !== 0 || c.unread !== 0);
  if (moved.length === 0) return;

  const uncounted: string[] = [];
  for (const [labelId, c] of moved) {
    if (
      (yield* sql`
    UPDATE labels SET total = MAX(0, total + ${c.total}), unread = MAX(0, unread + ${c.unread})
     WHERE accountId = ${accountId} AND id = ${labelId} AND total IS NOT NULL AND unread IS NOT NULL
   RETURNING 1`).length === 0
    )
      uncounted.push(labelId);
  }
  if (uncounted.length === 0) return;
  const rows = yield* readIds(
    yield* sql`SELECT id FROM labels WHERE accountId = ${accountId} AND id IN (SELECT value FROM json_each(${JSON.stringify(uncounted)}))`,
  );
  yield* recomputeLabelCounts(
    accountId,
    rows.map((r) => r.id),
  );
});

export const recountLabels = Effect.fnUntraced(function* (accountId: string, labelIds: string[]) {
  yield* recomputeLabelCounts(accountId, [...new Set(labelIds)]);
}, atomic);

/**
 * Recomputes and persists `labels.unread`/`total` for the given label ids from
 * the local message cache, as their lists show it (`countLabel`). Changes move
 * the counts instead (`moveCounts`); this is for mail written without them.
 */
const recomputeLabelCounts = Effect.fnUntraced(function* (accountId: string, labelIds: string[]) {
  const sql = yield* getDb;
  if (labelIds.length === 0) return;

  const rows = yield* readLabelCounts(
    yield* sql`
      SELECT ml.labelId AS labelId, COUNT(*) AS total, SUM(m.unread) AS unread
        FROM message_labels ml
        JOIN messages m ON m.accountId = ml.accountId AND m.id = ml.messageId
       WHERE ml.accountId = ${accountId} AND ml.labelId IN ${sql.in(labelIds)}
         AND (ml.labelId IN ('SPAM', 'TRASH') OR ${sql.literal(NOT_SPAM_TRASH)})
       GROUP BY ml.labelId
    `,
  );
  const counts = new Map(rows.map((r) => [r.labelId, { total: r.total, unread: r.unread ?? 0 }]));

  for (const labelId of labelIds) {
    const c = counts.get(labelId) ?? { total: 0, unread: 0 };
    yield* sql`UPDATE labels SET unread = ${c.unread}, total = ${c.total} WHERE accountId = ${accountId} AND id = ${labelId}`;
  }
});
