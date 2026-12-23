import * as Clock from "effect/Clock";
import { undisturbed } from "@otter/runtime/sql-client";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { getDb } from "./database.ts";
import { readCount } from "./rows.ts";

const readDownloadQueue = S.decodeUnknownEffect(
  S.Array(S.Struct({ id: S.String, threadId: S.String })),
);
const readBodyAttempts = S.decodeUnknownEffect(S.Array(S.Struct({ bodyAttempts: S.Number })));

export const getUndownloadedMessages = Effect.fnUntraced(function* (
  accountId: string,
  limit: number,
) {
  const sql = yield* getDb;
  return yield* readDownloadQueue(
    yield* sql`SELECT m.id, m.threadId FROM messages m
        WHERE m.accountId = ${accountId} AND m.detailFetched = 0 AND m.bodyRetryAt <= ${yield* Clock.currentTimeMillis}
        ORDER BY EXISTS (
          SELECT 1 FROM message_labels ml
           WHERE ml.accountId = m.accountId AND ml.messageId = m.id AND ml.labelId = 'INBOX'
        ) DESC, m.date DESC
        LIMIT ${limit}`,
  );
});

export const countUndownloaded = Effect.fnUntraced(function* (accountId: string) {
  const sql = yield* getDb;
  const [row] = yield* readCount(
    yield* sql`SELECT COUNT(*) AS n FROM messages WHERE accountId = ${accountId} AND detailFetched = 0 AND bodyRetryAt <= ${yield* Clock.currentTimeMillis}`,
  );
  return row?.n ?? 0;
});

const BODY_RETRY_BASE_MS = 10 * 60_000;

const BODY_RETRY_MAX_MS = 24 * 60 * 60_000;

export const markBodyFetchFailed = Effect.fnUntraced(function* (
  accountId: string,
  messageId: string,
) {
  const sql = yield* getDb;
  const [row] = yield* readBodyAttempts(
    yield* sql`SELECT bodyAttempts FROM messages WHERE accountId = ${accountId} AND id = ${messageId}`,
  );
  if (!row) return;
  const delay = Math.min(BODY_RETRY_BASE_MS * 2 ** row.bodyAttempts, BODY_RETRY_MAX_MS);
  yield* sql`UPDATE messages SET bodyAttempts = bodyAttempts + 1, bodyRetryAt = ${(yield* Clock.currentTimeMillis) + delay} WHERE accountId = ${accountId} AND id = ${messageId}`;
}, undisturbed);
