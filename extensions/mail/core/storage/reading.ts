import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { NOT_SPAM_TRASH } from "./scope.ts";
import { getDb, updatingThreads } from "./database.ts";
import { addressSet, recipientsOf } from "./contacts.ts";
import { threadPageQuery, matchedPage } from "./thread-index.ts";
import {
  readCopies,
  readThreads,
  readSummaries,
  readIds,
  readDetail,
  type MessageRow,
  isLabel,
  jsonList,
  SUMMARY_COLUMNS,
  rowToSummary,
  rowToThreadSummary,
  rowToDetail,
} from "./rows.ts";

const readSubject = S.decodeUnknownEffect(S.Array(S.Struct({ subject: S.String })));
const readSender = S.decodeUnknownEffect(S.Array(S.Struct({ fromEmail: S.String })));
const readCopyLabels = S.decodeUnknownEffect(
  S.Array(S.Struct({ id: S.String, labelIds: jsonList, own: jsonList })),
);
const readRecipients = S.decodeUnknownEffect(
  S.Array(S.Struct({ toField: S.String, cc: S.NullOr(S.String) })),
);
const readDraftRevision = S.decodeUnknownEffect(
  S.Array(S.Struct({ draftRevision: S.NullOr(S.String) })),
);
const readReplyHeaders = S.decodeUnknownEffect(
  S.Array(S.Struct({ messageIdHeader: S.NullOr(S.String), referencesHeader: S.NullOr(S.String) })),
);
const readDraftId = S.decodeUnknownEffect(S.Array(S.Struct({ draftId: S.NullOr(S.String) })));
const readSessionDraft = S.decodeUnknownEffect(
  S.Array(S.Struct({ draftId: S.String, messageId: S.String })),
);

/** Of copies with one Message-ID: the alias mailbox's own, then any but a draft, then the first. */
function copyRank(row: MessageRow, alias: string | undefined): number {
  const own =
    !!alias && (row.deliveredTo?.includes(`<${alias}>`) || row.fromEmail.toLowerCase() === alias)
      ? 0
      : 2;
  return own + (row.labelIds.filter(isLabel).includes("DRAFT") ? 1 : 0);
}

/** Each message once, unread while any copy is; actions still take every copy (`getCopies`). */
export const getThreadForReading = Effect.fnUntraced(function* (
  accountId: string,
  threadId: string,
  alias?: string,
) {
  const sql = yield* getDb;
  const rows = yield* readCopies(
    yield* sql`SELECT ${sql.literal(SUMMARY_COLUMNS)}, m.deliveredTo, m.messageIdHeader FROM messages m WHERE m.accountId = ${accountId} AND m.threadId = ${threadId} ORDER BY m.date ASC, m.id ASC`,
  );
  const shown = new Map<string, { row: MessageRow; unread: boolean }>();
  for (const row of rows) {
    const key = row.messageIdHeader ?? row.id;
    const kept = shown.get(key);
    const unread = row.unread === 1 || kept?.unread === true;
    if (!kept || copyRank(row, alias) < copyRank(kept.row, alias)) shown.set(key, { row, unread });
    else kept.unread = unread;
  }
  return rows.flatMap((row) => {
    const kept = shown.get(row.messageIdHeader ?? row.id);
    return kept?.row === row ? [{ ...rowToSummary(row), unread: kept.unread }] : [];
  });
});

const folderOf = (labelIds: readonly unknown[]): string =>
  labelIds
    .filter(isLabel)
    .filter((id) => !["UNREAD", "STARRED", "IMPORTANT"].includes(id) && !id.startsWith("category:"))
    .sort()
    .join();

/** With `sameFolder`, a Bcc'd copy beside it moves too, your own copy in Sent doesn't. */
export const getCopies = Effect.fnUntraced(function* (
  accountId: string,
  messageId: string,
  sameFolder = false,
) {
  const sql = yield* getDb;
  const rows = yield* readCopyLabels(
    yield* sql`SELECT c.id, c.labelIds, m.labelIds AS own FROM messages m
         JOIN messages c ON c.accountId = m.accountId AND c.threadId = m.threadId
                        AND c.messageIdHeader = m.messageIdHeader
        WHERE m.accountId = ${accountId} AND m.id = ${messageId} AND c.id != m.id`,
  );
  const copies = rows.filter((r) => !sameFolder || folderOf(r.labelIds) === folderOf(r.own));
  return [messageId, ...copies.map((r) => r.id)];
});

export const setDeliveredTo = Effect.fnUntraced(function* (
  accountId: string,
  messages: { id: string; deliveredTo: string[] }[],
) {
  const sql = yield* getDb;
  if (messages.length === 0) return;

  for (const m of messages) {
    const [row] = yield* readRecipients(
      yield* sql`SELECT toField, cc FROM messages WHERE accountId = ${accountId} AND id = ${m.id}`,
    );
    if (!row) continue;
    yield* sql`UPDATE messages SET deliveredTo = ${m.deliveredTo.length > 0 ? addressSet(m.deliveredTo) : null}, recipients = ${recipientsOf(row.toField, row.cc ?? undefined)} WHERE accountId = ${accountId} AND id = ${m.id}`;
  }
}, updatingThreads);

export const getThreadSummaries = Effect.fnUntraced(function* (
  accountId: string,
  threadIds: string[],
) {
  const sql = yield* getDb;
  if (threadIds.length === 0) return [];
  const rows = yield* readThreads(
    yield* sql.unsafe(
      threadPageQuery(
        matchedPage(
          `
          SELECT DISTINCT m.accountId AS accountId, m.threadId AS threadId
            FROM messages m
           WHERE m.accountId = ? AND m.threadId IN (SELECT value FROM json_each(?))
        `,
          false,
        ),
        false,
      ),
      [accountId, JSON.stringify(threadIds), threadIds.length, 0],
    ),
  );
  const byThread = new Map(rows.map((r) => [r.threadId, rowToThreadSummary(r)]));
  return threadIds.flatMap((id) => {
    const row = byThread.get(id);
    return row ? [row] : [];
  });
});

export const getThreadMessages = Effect.fnUntraced(function* (accountId: string, threadId: string) {
  const sql = yield* getDb;

  const rows = yield* readSummaries(
    yield* sql`SELECT ${sql.literal(SUMMARY_COLUMNS)} FROM messages m WHERE m.accountId = ${accountId} AND m.threadId = ${threadId} ORDER BY m.date ASC, m.id ASC`,
  );
  return rows.map(rowToSummary);
});

export const getThreadMessageIds = Effect.fnUntraced(function* (
  accountId: string,
  threadId: string,
) {
  const sql = yield* getDb;

  const rows = yield* readIds(
    yield* sql`SELECT id FROM messages WHERE accountId = ${accountId} AND threadId = ${threadId}`,
  );
  return rows.map((r) => r.id);
});

export const getMessageSubject = Effect.fnUntraced(function* (
  accountId: string,
  messageId: string,
) {
  const sql = yield* getDb;
  const [row] = yield* readSubject(
    yield* sql`SELECT subject FROM messages WHERE accountId = ${accountId} AND id = ${messageId}`,
  );
  return row?.subject;
});

export const getMessageSender = Effect.fnUntraced(function* (accountId: string, messageId: string) {
  const sql = yield* getDb;
  const [row] = yield* readSender(
    yield* sql`SELECT fromEmail FROM messages WHERE accountId = ${accountId} AND id = ${messageId}`,
  );
  return row?.fromEmail;
});

export const getMessageDetail = Effect.fnUntraced(function* (accountId: string, messageId: string) {
  const sql = yield* getDb;

  const [row] = yield* readDetail(
    yield* sql`SELECT * FROM messages WHERE accountId = ${accountId} AND id = ${messageId}`,
  );
  if (!row || row.detailFetched !== 1) return null;
  return rowToDetail(row);
});

export const getStoredDraftRevision = Effect.fnUntraced(function* (accountId: string, id: string) {
  const sql = yield* getDb;
  const [row] = yield* readDraftRevision(
    yield* sql`SELECT draftRevision FROM messages WHERE accountId = ${accountId} AND id = ${id}`,
  );
  return row?.draftRevision ?? null;
});

export const getStoredReplyHeaders = Effect.fnUntraced(function* (
  accountId: string,
  messageId: string,
) {
  const sql = yield* getDb;

  const [row] = yield* readReplyHeaders(
    yield* sql`SELECT messageIdHeader, referencesHeader FROM messages WHERE accountId = ${accountId} AND id = ${messageId}`,
  );
  return {
    messageIdHeader: row?.messageIdHeader ?? null,
    referencesHeader: row?.referencesHeader ?? null,
  };
});

export const getDraftId = Effect.fnUntraced(function* (accountId: string, messageId: string) {
  const sql = yield* getDb;

  const [own] = yield* readDraftId(
    yield* sql`SELECT draftId FROM messages WHERE accountId = ${accountId} AND id = ${messageId}`,
  );
  return own?.draftId ?? null;
});

export const getDraftForSession = Effect.fnUntraced(function* (
  accountId: string,
  sessionKey: string,
) {
  const sql = yield* getDb;
  const [result] = yield* readSessionDraft(
    yield* sql`SELECT m.draftId, m.id AS messageId FROM message_labels ml
     CROSS JOIN messages m ON m.accountId = ml.accountId AND m.id = ml.messageId
     WHERE ml.accountId = ${accountId} AND ml.labelId = 'DRAFT' AND m.draftSessionKey = ${sessionKey}
       AND m.draftId IS NOT NULL AND ${sql.literal(NOT_SPAM_TRASH)}
     ORDER BY m.date DESC, m.rowid DESC LIMIT 1`,
  );
  return result ?? null;
});
