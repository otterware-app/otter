import type { MessageSummary } from "@otter/contracts/mail-model";
import { getDb } from "./database.ts";
import { parseLabelIds } from "./rows.ts";
import { NOT_SPAM_TRASH } from "./scope.ts";

export function countedRows(
  accountId: string,
  messages: MessageSummary[],
): Map<string, { labelIds: string[]; unread: boolean }> {
  const rows = new Map<string, { labelIds: string[]; unread: boolean }>();
  for (let i = 0; i < messages.length; i += 500) {
    const chunk = messages.slice(i, i + 500).map((m) => m.id);
    const found = getDb()
      .prepare(
        `SELECT id, labelIds, unread FROM messages WHERE accountId = ? AND id IN (${chunk.map(() => "?").join(", ")})`,
      )
      .all(accountId, ...chunk) as unknown as { id: string; labelIds: string; unread: number }[];
    for (const r of found) {
      rows.set(r.id, { labelIds: parseLabelIds(r.labelIds), unread: r.unread === 1 });
    }
  }
  return rows;
}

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
export function moveCounts(accountId: string, counts: LabelCounts): void {
  const moved = [...counts].filter(([, c]) => c.total !== 0 || c.unread !== 0);
  if (moved.length === 0) return;
  const d = getDb();
  const move = d.prepare(`
    UPDATE labels SET total = MAX(0, total + ?), unread = MAX(0, unread + ?)
     WHERE accountId = ? AND id = ? AND total IS NOT NULL AND unread IS NOT NULL
  `);
  const uncounted: string[] = [];
  for (const [labelId, c] of moved) {
    if (move.run(c.total, c.unread, accountId, labelId).changes === 0) uncounted.push(labelId);
  }
  if (uncounted.length === 0) return;
  const rows = d
    .prepare("SELECT id FROM labels WHERE accountId = ? AND id IN (SELECT value FROM json_each(?))")
    .all(accountId, JSON.stringify(uncounted)) as unknown as { id: string }[];
  recomputeLabelCounts(
    accountId,
    rows.map((r) => r.id),
  );
}

export function recountLabels(accountId: string, labelIds: string[]): void {
  recomputeLabelCounts(accountId, [...new Set(labelIds)]);
}

/**
 * Recomputes and persists `labels.unread`/`total` for the given label ids from
 * the local message cache, as their lists show it (`countLabel`). Changes move
 * the counts instead (`moveCounts`); this is for mail written without them.
 */
function recomputeLabelCounts(accountId: string, labelIds: string[]): void {
  if (labelIds.length === 0) return;
  const d = getDb();
  const placeholders = labelIds.map(() => "?").join(", ");
  const rows = d
    .prepare(`
      SELECT ml.labelId AS labelId, COUNT(*) AS total, SUM(m.unread) AS unread
        FROM message_labels ml
        JOIN messages m ON m.accountId = ml.accountId AND m.id = ml.messageId
       WHERE ml.accountId = ? AND ml.labelId IN (${placeholders})
         AND (ml.labelId IN ('SPAM', 'TRASH') OR ${NOT_SPAM_TRASH})
       GROUP BY ml.labelId
    `)
    .all(accountId, ...labelIds) as unknown as {
    labelId: string;
    total: number;
    unread: number | null;
  }[];
  const counts = new Map(rows.map((r) => [r.labelId, { total: r.total, unread: r.unread ?? 0 }]));
  const update = d.prepare(
    "UPDATE labels SET unread = ?, total = ? WHERE accountId = ? AND id = ?",
  );
  for (const labelId of labelIds) {
    const c = counts.get(labelId) ?? { total: 0, unread: 0 };
    update.run(c.unread, c.total, accountId, labelId);
  }
}
