import { getDb } from "./database.ts";

export function getUndownloadedMessages(
  accountId: string,
  limit: number,
): { id: string; threadId: string }[] {
  return getDb()
    .prepare(
      `SELECT m.id, m.threadId FROM messages m
        WHERE m.accountId = ? AND m.detailFetched = 0 AND m.bodyRetryAt <= ?
        ORDER BY EXISTS (
          SELECT 1 FROM message_labels ml
           WHERE ml.accountId = m.accountId AND ml.messageId = m.id AND ml.labelId = 'INBOX'
        ) DESC, m.date DESC
        LIMIT ?`,
    )
    .all(accountId, Date.now(), limit) as unknown as { id: string; threadId: string }[];
}

export function countUndownloaded(accountId: string): number {
  const row = getDb()
    .prepare(
      "SELECT COUNT(*) AS n FROM messages WHERE accountId = ? AND detailFetched = 0 AND bodyRetryAt <= ?",
    )
    .get(accountId, Date.now()) as unknown as { n: number };
  return row?.n ?? 0;
}

const BODY_RETRY_BASE_MS = 10 * 60_000;

const BODY_RETRY_MAX_MS = 24 * 60 * 60_000;

export function markBodyFetchFailed(accountId: string, messageId: string): void {
  const row = getDb()
    .prepare("SELECT bodyAttempts FROM messages WHERE accountId = ? AND id = ?")
    .get(accountId, messageId) as unknown as { bodyAttempts: number } | undefined;
  if (!row) return;
  const delay = Math.min(BODY_RETRY_BASE_MS * 2 ** row.bodyAttempts, BODY_RETRY_MAX_MS);
  getDb()
    .prepare(
      "UPDATE messages SET bodyAttempts = bodyAttempts + 1, bodyRetryAt = ? WHERE accountId = ? AND id = ?",
    )
    .run(Date.now() + delay, accountId, messageId);
}
