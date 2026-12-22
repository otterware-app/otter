import { undisturbed } from "@otter/runtime/sql-client";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { NOT_SPAM_TRASH } from "./scope.ts";
import { withPendingLabels } from "./pending-label-writes.ts";
import type { MessageSummary, MessageDetail } from "@otter/contracts/mail-model";
import { getDb, atomic, updatingThreads } from "./database.ts";
import { unmarkDeleted, recordDeleted } from "./deletions.ts";
import { type LabelCounts, countedRows, addCounts, moveCounts } from "./counts.ts";
import { recipientsOf, addressSet } from "./contacts.ts";
import { refreshThreads } from "./thread-index.ts";
import { getThreadMessageIds } from "./reading.ts";
import { readIds, readLabelState, labelsJson } from "./rows.ts";

const readLabelIds = S.decodeUnknownEffect(S.Array(S.Struct({ labelIds: labelsJson })));
const readLabelId = S.decodeUnknownEffect(S.Array(S.Struct({ labelId: S.String })));

/**
 * `counted`: the labels' counts move by what the rows change, as for new mail. Without it they're
 * left as they are, as for a backfill, whose mail the server's counts already have.
 */
export const upsertMessages = Effect.fnUntraced(function* (
  accountId: string,
  fetched: MessageSummary[],
  opts: { counted?: boolean } = {},
) {
  if (fetched.length === 0) return;
  yield* updatingThreads(writeSummaries(accountId, fetched, opts.counted));
  unmarkDeleted(
    accountId,
    fetched.map((m) => m.id),
  );
}, undisturbed);

const writeSummaries = Effect.fnUntraced(function* (
  accountId: string,
  fetched: MessageSummary[],
  counted = false,
) {
  const sql = yield* getDb;
  // Gmail may not have caught up with changes made here moments ago; keep them.
  const messages = withPendingLabels(accountId, fetched);

  const counts: LabelCounts = new Map();
  const before = counted ? yield* countedRows(accountId, messages) : null;

  // A downloaded message's attachments are known: a summary doesn't override them.
  // Before that a summary can say it has some (Outlook's, or Gmail's guess from a
  // multipart/mixed message) but never that it has none, which a list can't tell.
  // A summary without Cc (Gmail's lists) keeps the Cc, and the recipients, a detail brought.

  // A draft edited elsewhere keeps its id on Outlook: its cached body is read again.

  const labelsById = new Map<string, string[]>();
  for (const m of messages) {
    if (m.draftRevision)
      yield* sql`
    UPDATE messages SET detailFetched = 0
     WHERE accountId = ${accountId} AND id = ${m.id} AND detailFetched = 1 AND draftRevision IS NOT ${m.draftRevision}
  `;
    yield* sql`
    INSERT INTO messages
      (accountId, id, threadId, fromName, fromEmail, toField, subject, snippet, date, unread, starred, hasAttachments, labelIds, messageIdHeader, referencesHeader, cc, recipients, deliveredTo, draftRevision)
    VALUES (${accountId}, ${m.id}, ${m.threadId || m.id}, ${m.fromName}, ${m.fromEmail}, ${m.to}, ${m.subject}, ${m.snippet}, ${m.date}, ${m.unread ? 1 : 0}, ${m.starred ? 1 : 0}, ${m.hasAttachments ? 1 : 0}, ${JSON.stringify(m.labelIds)}, ${m.messageIdHeader ?? null}, ${m.referencesHeader ?? null}, ${m.cc ?? null}, ${recipientsOf(m.to, m.cc)}, ${m.deliveredTo?.length ? addressSet(m.deliveredTo) : null}, ${m.draftRevision ?? null})
    ON CONFLICT(accountId, id) DO UPDATE SET
      threadId       = excluded.threadId,
      fromName       = excluded.fromName,
      fromEmail      = excluded.fromEmail,
      toField        = excluded.toField,
      subject        = excluded.subject,
      snippet        = excluded.snippet,
      date           = excluded.date,
      unread         = excluded.unread,
      starred        = excluded.starred,
      labelIds       = excluded.labelIds,
      draftRevision = COALESCE(excluded.draftRevision, messages.draftRevision),
      hasAttachments = CASE WHEN excluded.draftRevision IS NOT NULL AND excluded.draftRevision IS NOT messages.draftRevision THEN excluded.hasAttachments
                            WHEN messages.detailFetched = 1 THEN messages.hasAttachments
                            ELSE MAX(messages.hasAttachments, excluded.hasAttachments) END,
      messageIdHeader  = COALESCE(excluded.messageIdHeader, messages.messageIdHeader),
      referencesHeader = COALESCE(excluded.referencesHeader, messages.referencesHeader),
      cc               = COALESCE(excluded.cc, messages.cc),
      recipients       = CASE WHEN excluded.cc IS NULL AND messages.recipients IS NOT NULL
                              THEN messages.recipients ELSE excluded.recipients END,
      deliveredTo      = COALESCE(excluded.deliveredTo, messages.deliveredTo)
  `;
    labelsById.set(m.id, m.labelIds);
    if (!before) continue;
    const prior = before.get(m.id);
    if (prior) addCounts(counts, prior.labelIds, prior.unread, -1);
    addCounts(counts, m.labelIds, m.unread, 1);
    before.set(m.id, { labelIds: m.labelIds, unread: m.unread });
  }
  const labels = JSON.stringify(Object.fromEntries(labelsById));
  yield* sql`
    DELETE FROM message_labels
     WHERE accountId = ${accountId} AND messageId IN (SELECT key FROM json_each(${labels}))
  `;
  yield* sql`
    INSERT OR IGNORE INTO message_labels (accountId, messageId, labelId)
    SELECT ${accountId}, m.key, l.value FROM json_each(${labels}) m CROSS JOIN json_each(m.value) l
  `;
  yield* moveCounts(accountId, counts);
});

export const upsertMessageDetail = Effect.fnUntraced(function* (
  accountId: string,
  detail: MessageDetail,
  opts: { counted?: boolean } = {},
) {
  yield* upsertMessageDetails(accountId, [detail], opts);
});

export const upsertMessageDetails = Effect.fnUntraced(function* (
  accountId: string,
  details: MessageDetail[],
  opts: { counted?: boolean } = {},
) {
  const sql = yield* getDb;
  if (details.length === 0) return;

  yield* updatingThreads(
    Effect.gen(function* () {
      yield* writeSummaries(accountId, details, opts.counted);
      for (const detail of details) {
        yield* sql`
    UPDATE messages
       SET cc = ${detail.cc ?? null}, recipients = ${recipientsOf(detail.to, detail.cc)}, bcc = ${detail.bcc ?? null}, replyTo = ${detail.replyTo ?? null}, bodyHtml = ${detail.bodyHtml}, bodyText = ${detail.bodyText}, attachments = ${JSON.stringify(detail.attachments)}, hasAttachments = ${detail.hasAttachments ? 1 : 0}, draftRevision = ${detail.draftRevision ?? null}, detailFetched = 1
     WHERE accountId = ${accountId} AND id = ${detail.id}
  `;
      }
    }),
  );
  unmarkDeleted(
    accountId,
    details.map((d) => d.id),
  );
}, undisturbed);

/** Gmail and IMAP can replace a draft's message ID on every save. */
export const deleteOlderDraftVersions = Effect.fnUntraced(function* (
  accountId: string,
  draftId: string,
  keepMessageId: string,
) {
  const sql = yield* getDb;

  const rows = yield* readIds(
    yield* sql`SELECT m.id FROM message_labels ml
        CROSS JOIN messages m ON m.accountId = ml.accountId AND m.id = ml.messageId
       WHERE ml.accountId = ${accountId} AND ml.labelId = 'DRAFT'
         AND m.draftId = ${draftId} AND m.id != ${keepMessageId} AND ${sql.literal(NOT_SPAM_TRASH)}`,
  );
  for (const row of rows) yield* deleteMessage(accountId, row.id);
}, undisturbed);

const deleteMessageRow = Effect.fnUntraced(function* (accountId: string, messageId: string) {
  const sql = yield* getDb;

  const [existing] = yield* readLabelState(
    yield* sql`SELECT labelIds, unread FROM messages WHERE accountId = ${accountId} AND id = ${messageId}`,
  );
  if (!existing) return false;
  const counts: LabelCounts = new Map();
  addCounts(counts, existing.labelIds, existing.unread === 1, -1);

  yield* sql`DELETE FROM messages WHERE accountId = ${accountId} AND id = ${messageId}`;
  yield* sql`DELETE FROM message_labels WHERE accountId = ${accountId} AND messageId = ${messageId}`;
  yield* moveCounts(accountId, counts);
  return true;
}, updatingThreads);

export const deleteMessage = Effect.fnUntraced(function* (accountId: string, messageId: string) {
  const deleted = yield* deleteMessageRow(accountId, messageId);
  recordDeleted(accountId, [messageId]);
  return deleted;
}, undisturbed);

export const renameMessage = Effect.fnUntraced(function* (
  accountId: string,
  fromId: string,
  toId: string,
  labelIds: string[],
) {
  const sql = yield* getDb;

  const prior = yield* getMessageLabelIds(accountId, fromId);
  if (!prior) return;
  if (yield* getMessageLabelIds(accountId, toId)) {
    yield* deleteMessageRow(accountId, fromId);
  } else {
    yield* sql`UPDATE messages SET id = ${toId} WHERE accountId = ${accountId} AND id = ${fromId}`;
    yield* sql`UPDATE message_labels SET messageId = ${toId} WHERE accountId = ${accountId} AND messageId = ${fromId}`;
    yield* refreshThreads(sql);
  }
  const current = (yield* getMessageLabelIds(accountId, toId)) ?? [];
  yield* applyLabelChange(
    accountId,
    toId,
    labelIds.filter((l) => !current.includes(l)),
    current.filter((l) => !labelIds.includes(l)),
  );
}, atomic);

export const getMessageIdsByHeader = Effect.fnUntraced(function* (
  accountId: string,
  messageIdHeader: string,
) {
  const sql = yield* getDb;
  const rows = yield* readIds(
    yield* sql`SELECT id FROM messages WHERE accountId = ${accountId} AND messageIdHeader = ${messageIdHeader}`,
  );
  return rows.map((r) => r.id);
});

export const getMessageIdsWithPrefix = Effect.fnUntraced(function* (
  accountId: string,
  prefix: string,
) {
  const sql = yield* getDb;
  const rows = yield* readIds(
    yield* sql`SELECT id FROM messages WHERE accountId = ${accountId} AND id >= ${prefix} AND id < ${`${prefix}\uffff`}`,
  );
  return rows.map((r) => r.id);
});

export const getMessageLabelIds = Effect.fnUntraced(function* (
  accountId: string,
  messageId: string,
) {
  const sql = yield* getDb;
  const [row] = yield* readLabelIds(
    yield* sql`SELECT labelIds FROM messages WHERE accountId = ${accountId} AND id = ${messageId}`,
  );
  return row ? row.labelIds : null;
});

type Change = { id: string; add: string[]; remove: string[] };
export const applyLabelChange = Effect.fnUntraced(function* (
  accountId: string,
  id: string,
  add: string[],
  remove: string[],
) {
  yield* applyLabelChanges(accountId, [{ id, add, remove }]);
});

/** One transaction covers every copy, the label counts and the thread index. */
export const applyLabelChanges = Effect.fnUntraced(function* (
  accountId: string,
  changes: Change[],
) {
  const sql = yield* getDb;
  if (!changes.length) return;

  const counts: LabelCounts = new Map();

  for (const { id, add, remove } of changes) {
    const [existing] = yield* readLabelState(
      yield* sql`SELECT labelIds, unread FROM messages WHERE accountId = ${accountId} AND id = ${id}`,
    );
    if (!existing) continue;
    addCounts(counts, existing.labelIds, existing.unread === 1, -1);
    for (const lid of remove)
      yield* sql`DELETE FROM message_labels WHERE accountId = ${accountId} AND messageId = ${id} AND labelId = ${lid}`;
    for (const lid of add)
      yield* sql`INSERT OR IGNORE INTO message_labels (accountId, messageId, labelId) VALUES (${accountId}, ${id}, ${lid})`;
    const next = (yield* readLabelId(
      yield* sql`SELECT labelId FROM message_labels WHERE accountId = ${accountId} AND messageId = ${id}`,
    )).map((row) => row.labelId);
    const unread = next.includes("UNREAD");
    yield* sql`UPDATE messages SET labelIds = ${JSON.stringify(next)}, unread = ${unread ? 1 : 0}, starred = ${next.includes("STARRED") ? 1 : 0} WHERE accountId = ${accountId} AND id = ${id}`;
    addCounts(counts, next, unread, 1);
  }
  yield* moveCounts(accountId, counts);
}, updatingThreads);

export const deleteThread = Effect.fnUntraced(function* (accountId: string, threadId: string) {
  for (const id of yield* getThreadMessageIds(accountId, threadId)) {
    yield* deleteMessage(accountId, id);
  }
}, undisturbed);

/** A saved draft's attachment IDs need a fresh detail before it is reopened. */
export const invalidateMessageDetail = Effect.fnUntraced(function* (accountId: string, id: string) {
  const sql = yield* getDb;
  yield* sql`UPDATE messages SET detailFetched = 0 WHERE accountId = ${accountId} AND id = ${id}`;
});

export const setReplyHeaders = Effect.fnUntraced(function* (
  accountId: string,
  messageId: string,
  messageIdHeader: string | null,
  referencesHeader: string | null,
) {
  const sql = yield* getDb;
  yield* sql`UPDATE messages SET messageIdHeader = ${messageIdHeader}, referencesHeader = ${referencesHeader} WHERE accountId = ${accountId} AND id = ${messageId}`;
});

export const setDraftId = Effect.fnUntraced(function* (
  accountId: string,
  messageId: string,
  draftId: string,
  sessionKey?: string,
) {
  const sql = yield* getDb;
  yield* sql`UPDATE messages SET draftId = ${draftId}, draftSessionKey = COALESCE(${sessionKey ?? null}, draftSessionKey) WHERE accountId = ${accountId} AND id = ${messageId}`;
});
