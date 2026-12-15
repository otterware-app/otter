import { NOT_SPAM_TRASH } from "./scope.ts";
import { withPendingLabels } from "./pending-label-writes.ts";
import type { MessageSummary, MessageDetail } from "@otter/contracts/mail-model";
import { inTransaction, getDb } from "./database.ts";
import { unmarkDeleted, recordDeleted } from "./deletions.ts";
import { type LabelCounts, countedRows, addCounts, moveCounts } from "./counts.ts";
import { recipientsOf, addressSet } from "./contacts.ts";
import { parseLabelIds } from "./rows.ts";
import { refreshThreads } from "./thread-index.ts";
import { getThreadMessageIds } from "./reading.ts";

/**
 * `counted`: the labels' counts move by what the rows change, as for new mail. Without it they're
 * left as they are, as for a backfill, whose mail the server's counts already have.
 */
export function upsertMessages(
  accountId: string,
  fetched: MessageSummary[],
  opts: { counted?: boolean } = {},
): void {
  if (fetched.length === 0) return;
  inTransaction(() => writeSummaries(accountId, fetched, opts.counted));
  unmarkDeleted(
    accountId,
    fetched.map((m) => m.id),
  );
}

function writeSummaries(accountId: string, fetched: MessageSummary[], counted = false): void {
  // Gmail may not have caught up with changes made here moments ago; keep them.
  const messages = withPendingLabels(accountId, fetched);
  const d = getDb();
  const counts: LabelCounts = new Map();
  const before = counted ? countedRows(accountId, messages) : null;

  // A downloaded message's attachments are known: a summary doesn't override them.
  // Before that a summary can say it has some (Outlook's, or Gmail's guess from a
  // multipart/mixed message) but never that it has none, which a list can't tell.
  // A summary without Cc (Gmail's lists) keeps the Cc, and the recipients, a detail brought.
  const upsert = d.prepare(`
    INSERT INTO messages
      (accountId, id, threadId, fromName, fromEmail, toField, subject, snippet, date, unread, starred, hasAttachments, labelIds, messageIdHeader, referencesHeader, cc, recipients, deliveredTo, draftRevision)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
  `);
  // A draft edited elsewhere keeps its id on Outlook: its cached body is read again.
  const staleBody = d.prepare(`
    UPDATE messages SET detailFetched = 0
     WHERE accountId = ? AND id = ? AND detailFetched = 1 AND draftRevision IS NOT ?
  `);
  const labelsById = new Map<string, string[]>();
  for (const m of messages) {
    if (m.draftRevision) staleBody.run(accountId, m.id, m.draftRevision);
    upsert.run(
      accountId,
      m.id,
      m.threadId || m.id,
      m.fromName,
      m.fromEmail,
      m.to,
      m.subject,
      m.snippet,
      m.date,
      m.unread ? 1 : 0,
      m.starred ? 1 : 0,
      m.hasAttachments ? 1 : 0,
      JSON.stringify(m.labelIds),
      m.messageIdHeader ?? null,
      m.referencesHeader ?? null,
      m.cc ?? null,
      recipientsOf(m.to, m.cc),
      m.deliveredTo?.length ? addressSet(m.deliveredTo) : null,
      m.draftRevision ?? null,
    );
    labelsById.set(m.id, m.labelIds);
    if (!before) continue;
    const prior = before.get(m.id);
    if (prior) addCounts(counts, prior.labelIds, prior.unread, -1);
    addCounts(counts, m.labelIds, m.unread, 1);
    before.set(m.id, { labelIds: m.labelIds, unread: m.unread });
  }
  const labels = JSON.stringify(Object.fromEntries(labelsById));
  d.prepare(`
    DELETE FROM message_labels
     WHERE accountId = ? AND messageId IN (SELECT key FROM json_each(?))
  `).run(accountId, labels);
  d.prepare(`
    INSERT OR IGNORE INTO message_labels (accountId, messageId, labelId)
    SELECT ?, m.key, l.value FROM json_each(?) m CROSS JOIN json_each(m.value) l
  `).run(accountId, labels);
  moveCounts(accountId, counts);
}

export function upsertMessageDetail(
  accountId: string,
  detail: MessageDetail,
  opts: { counted?: boolean } = {},
): void {
  upsertMessageDetails(accountId, [detail], opts);
}

export function upsertMessageDetails(
  accountId: string,
  details: MessageDetail[],
  opts: { counted?: boolean } = {},
): void {
  if (details.length === 0) return;
  const setBody = getDb().prepare(`
    UPDATE messages
       SET cc = ?, recipients = ?, bcc = ?, replyTo = ?, bodyHtml = ?, bodyText = ?, attachments = ?, hasAttachments = ?, draftRevision = ?, detailFetched = 1
     WHERE accountId = ? AND id = ?
  `);
  inTransaction(() => {
    writeSummaries(accountId, details, opts.counted);
    for (const detail of details) {
      setBody.run(
        detail.cc ?? null,
        recipientsOf(detail.to, detail.cc),
        detail.bcc ?? null,
        detail.replyTo ?? null,
        detail.bodyHtml,
        detail.bodyText,
        JSON.stringify(detail.attachments),
        detail.hasAttachments ? 1 : 0,
        detail.draftRevision ?? null,
        accountId,
        detail.id,
      );
    }
  });
  unmarkDeleted(
    accountId,
    details.map((d) => d.id),
  );
}

/** Gmail and IMAP can replace a draft's message ID on every save. */
export function deleteOlderDraftVersions(
  accountId: string,
  draftId: string,
  keepMessageId: string,
): void {
  const d = getDb();
  const rows = d
    .prepare(
      `SELECT m.id FROM message_labels ml
        CROSS JOIN messages m ON m.accountId = ml.accountId AND m.id = ml.messageId
       WHERE ml.accountId = ? AND ml.labelId = 'DRAFT'
         AND m.draftId = ? AND m.id != ? AND ${NOT_SPAM_TRASH}`,
    )
    .all(accountId, draftId, keepMessageId) as unknown as { id: string }[];
  for (const row of rows) deleteMessage(accountId, row.id);
}

function deleteMessageRow(accountId: string, messageId: string): boolean {
  const d = getDb();
  const existing = d
    .prepare("SELECT labelIds, unread FROM messages WHERE accountId = ? AND id = ?")
    .get(accountId, messageId) as unknown as { labelIds: string; unread: number } | undefined;
  if (!existing) return false;
  const counts: LabelCounts = new Map();
  addCounts(counts, parseLabelIds(existing.labelIds), existing.unread === 1, -1);

  inTransaction(() => {
    d.prepare("DELETE FROM messages WHERE accountId = ? AND id = ?").run(accountId, messageId);
    d.prepare("DELETE FROM message_labels WHERE accountId = ? AND messageId = ?").run(
      accountId,
      messageId,
    );
    moveCounts(accountId, counts);
  });
  return true;
}

export function deleteMessage(accountId: string, messageId: string): boolean {
  const deleted = deleteMessageRow(accountId, messageId);
  recordDeleted(accountId, [messageId]);
  return deleted;
}

export function renameMessage(
  accountId: string,
  fromId: string,
  toId: string,
  labelIds: string[],
): void {
  const d = getDb();
  const prior = getMessageLabelIds(accountId, fromId);
  if (!prior) return;
  if (getMessageLabelIds(accountId, toId)) {
    deleteMessageRow(accountId, fromId);
  } else {
    d.exec("BEGIN");
    try {
      d.prepare("UPDATE messages SET id = ? WHERE accountId = ? AND id = ?").run(
        toId,
        accountId,
        fromId,
      );
      d.prepare(
        "UPDATE message_labels SET messageId = ? WHERE accountId = ? AND messageId = ?",
      ).run(toId, accountId, fromId);
      refreshThreads(d);
      d.exec("COMMIT");
    } catch (err) {
      d.exec("ROLLBACK");
      throw err;
    }
  }
  const current = getMessageLabelIds(accountId, toId) ?? [];
  applyLabelChange(
    accountId,
    toId,
    labelIds.filter((l) => !current.includes(l)),
    current.filter((l) => !labelIds.includes(l)),
  );
}

export function getMessageIdsByHeader(accountId: string, messageIdHeader: string): string[] {
  const rows = getDb()
    .prepare("SELECT id FROM messages WHERE accountId = ? AND messageIdHeader = ?")
    .all(accountId, messageIdHeader) as unknown as { id: string }[];
  return rows.map((r) => r.id);
}

export function getMessageIdsWithPrefix(accountId: string, prefix: string): string[] {
  const rows = getDb()
    .prepare("SELECT id FROM messages WHERE accountId = ? AND id >= ? AND id < ?")
    .all(accountId, prefix, `${prefix}\uffff`) as unknown as { id: string }[];
  return rows.map((r) => r.id);
}

export function getMessageLabelIds(accountId: string, messageId: string): string[] | null {
  const row = getDb()
    .prepare("SELECT labelIds FROM messages WHERE accountId = ? AND id = ?")
    .get(accountId, messageId) as unknown as { labelIds: string } | undefined;
  return row ? parseLabelIds(row.labelIds) : null;
}

type Change = { id: string; add: string[]; remove: string[] };
export function applyLabelChange(accountId: string, id: string, add: string[], remove: string[]) {
  applyLabelChanges(accountId, [{ id, add, remove }]);
}

/** One transaction covers every copy, the label counts and the thread index. */
export function applyLabelChanges(accountId: string, changes: Change[]): void {
  if (!changes.length) return;
  const d = getDb();
  const read = d.prepare("SELECT labelIds, unread FROM messages WHERE accountId = ? AND id = ?");
  const removeLabel = d.prepare(
    "DELETE FROM message_labels WHERE accountId = ? AND messageId = ? AND labelId = ?",
  );
  const addLabel = d.prepare(
    "INSERT OR IGNORE INTO message_labels (accountId, messageId, labelId) VALUES (?, ?, ?)",
  );
  const labels = d.prepare(
    "SELECT labelId FROM message_labels WHERE accountId = ? AND messageId = ?",
  );
  const update = d.prepare(
    "UPDATE messages SET labelIds = ?, unread = ?, starred = ? WHERE accountId = ? AND id = ?",
  );
  const counts: LabelCounts = new Map();
  inTransaction(() => {
    for (const { id, add, remove } of changes) {
      const existing = read.get(accountId, id) as unknown as
        | { labelIds: string; unread: number }
        | undefined;
      if (!existing) continue;
      addCounts(counts, parseLabelIds(existing.labelIds), existing.unread === 1, -1);
      for (const lid of remove) removeLabel.run(accountId, id, lid);
      for (const lid of add) addLabel.run(accountId, id, lid);
      const next = (labels.all(accountId, id) as unknown as { labelId: string }[]).map(
        (row) => row.labelId,
      );
      const unread = next.includes("UNREAD");
      update.run(
        JSON.stringify(next),
        unread ? 1 : 0,
        next.includes("STARRED") ? 1 : 0,
        accountId,
        id,
      );
      addCounts(counts, next, unread, 1);
    }
    moveCounts(accountId, counts);
  });
}

export function deleteThread(accountId: string, threadId: string): void {
  for (const id of getThreadMessageIds(accountId, threadId)) {
    deleteMessage(accountId, id);
  }
}

/** A saved draft's attachment IDs need a fresh detail before it is reopened. */
export function invalidateMessageDetail(accountId: string, id: string): void {
  getDb()
    .prepare("UPDATE messages SET detailFetched = 0 WHERE accountId = ? AND id = ?")
    .run(accountId, id);
}

export function setReplyHeaders(
  accountId: string,
  messageId: string,
  messageIdHeader: string | null,
  referencesHeader: string | null,
): void {
  getDb()
    .prepare(
      "UPDATE messages SET messageIdHeader = ?, referencesHeader = ? WHERE accountId = ? AND id = ?",
    )
    .run(messageIdHeader, referencesHeader, accountId, messageId);
}

export function setDraftId(
  accountId: string,
  messageId: string,
  draftId: string,
  sessionKey?: string,
): void {
  getDb()
    .prepare(
      "UPDATE messages SET draftId = ?, draftSessionKey = COALESCE(?, draftSessionKey) WHERE accountId = ? AND id = ?",
    )
    .run(draftId, sessionKey ?? null, accountId, messageId);
}
