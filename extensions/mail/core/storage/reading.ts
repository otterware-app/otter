import { NOT_SPAM_TRASH } from "./scope.ts";
import type { MessageSummary, MessageDetail } from "@otter/contracts/mail-model";
import {
  type MessageRow,
  parseLabelIds,
  SUMMARY_COLUMNS,
  rowToSummary,
  type ThreadRow,
  rowToThreadSummary,
  rowToDetail,
} from "./rows.ts";
import { stmt } from "@otter/runtime/sqlite";
import { getDb, inTransaction } from "./database.ts";
import { addressSet, recipientsOf } from "./contacts.ts";
import { threadPageQuery, matchedPage } from "./thread-index.ts";

/** Of copies with one Message-ID: the alias mailbox's own, then any but a draft, then the first. */
function copyRank(row: MessageRow, alias: string | undefined): number {
  const own =
    !!alias && (row.deliveredTo?.includes(`<${alias}>`) || row.fromEmail.toLowerCase() === alias)
      ? 0
      : 2;
  return own + (parseLabelIds(row.labelIds).includes("DRAFT") ? 1 : 0);
}

/** Each message once, unread while any copy is; actions still take every copy (`getCopies`). */
export function getThreadForReading(
  accountId: string,
  threadId: string,
  alias?: string,
): MessageSummary[] {
  const rows = stmt(
    getDb(),
    `SELECT ${SUMMARY_COLUMNS}, m.deliveredTo, m.messageIdHeader FROM messages m WHERE m.accountId = ? AND m.threadId = ? ORDER BY m.date ASC, m.id ASC`,
  ).all(accountId, threadId) as unknown as MessageRow[];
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
}

const folderOf = (labelIds: string): string =>
  parseLabelIds(labelIds)
    .filter((id) => !["UNREAD", "STARRED", "IMPORTANT"].includes(id) && !id.startsWith("category:"))
    .sort()
    .join();

/** With `sameFolder`, a Bcc'd copy beside it moves too, your own copy in Sent doesn't. */
export function getCopies(accountId: string, messageId: string, sameFolder = false): string[] {
  const rows = getDb()
    .prepare(
      `SELECT c.id, c.labelIds, m.labelIds AS own FROM messages m
         JOIN messages c ON c.accountId = m.accountId AND c.threadId = m.threadId
                        AND c.messageIdHeader = m.messageIdHeader
        WHERE m.accountId = ? AND m.id = ? AND c.id != m.id`,
    )
    .all(accountId, messageId) as unknown as { id: string; labelIds: string; own: string }[];
  const copies = rows.filter((r) => !sameFolder || folderOf(r.labelIds) === folderOf(r.own));
  return [messageId, ...copies.map((r) => r.id)];
}

export function setDeliveredTo(
  accountId: string,
  messages: { id: string; deliveredTo: string[] }[],
): void {
  if (messages.length === 0) return;
  const d = getDb();
  const read = d.prepare("SELECT toField, cc FROM messages WHERE accountId = ? AND id = ?");
  const write = d.prepare(
    "UPDATE messages SET deliveredTo = ?, recipients = ? WHERE accountId = ? AND id = ?",
  );
  inTransaction(() => {
    for (const m of messages) {
      const row = read.get(accountId, m.id) as unknown as
        | { toField: string; cc: string | null }
        | undefined;
      if (!row) continue;
      write.run(
        m.deliveredTo.length > 0 ? addressSet(m.deliveredTo) : null,
        recipientsOf(row.toField, row.cc ?? undefined),
        accountId,
        m.id,
      );
    }
  });
}

export function getThreadSummaries(accountId: string, threadIds: string[]): MessageSummary[] {
  if (threadIds.length === 0) return [];
  const rows = getDb()
    .prepare(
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
    )
    .all(accountId, JSON.stringify(threadIds), threadIds.length, 0) as unknown as ThreadRow[];
  const byThread = new Map(rows.map((r) => [r.threadId, rowToThreadSummary(r)]));
  return threadIds.flatMap((id) => {
    const row = byThread.get(id);
    return row ? [row] : [];
  });
}

export function getThreadMessages(accountId: string, threadId: string): MessageSummary[] {
  const d = getDb();
  const rows = stmt(
    d,
    `SELECT ${SUMMARY_COLUMNS} FROM messages m WHERE m.accountId = ? AND m.threadId = ? ORDER BY m.date ASC, m.id ASC`,
  ).all(accountId, threadId) as unknown as MessageRow[];
  return rows.map(rowToSummary);
}

export function getThreadMessageIds(accountId: string, threadId: string): string[] {
  const d = getDb();
  const rows = d
    .prepare("SELECT id FROM messages WHERE accountId = ? AND threadId = ?")
    .all(accountId, threadId) as unknown as { id: string }[];
  return rows.map((r) => r.id);
}

export function getMessageSubject(accountId: string, messageId: string): string | undefined {
  const row = stmt(getDb(), "SELECT subject FROM messages WHERE accountId = ? AND id = ?").get(
    accountId,
    messageId,
  );
  return typeof row?.subject === "string" ? row.subject : undefined;
}

export function getMessageSender(accountId: string, messageId: string): string | undefined {
  const row = stmt(getDb(), "SELECT fromEmail FROM messages WHERE accountId = ? AND id = ?").get(
    accountId,
    messageId,
  );
  return typeof row?.fromEmail === "string" ? row.fromEmail : undefined;
}

export function getMessageDetail(accountId: string, messageId: string): MessageDetail | null {
  const d = getDb();
  const row = stmt(d, "SELECT * FROM messages WHERE accountId = ? AND id = ?").get(
    accountId,
    messageId,
  ) as unknown as MessageRow | undefined;
  if (!row || row.detailFetched !== 1) return null;
  return rowToDetail(row);
}

export function getStoredDraftRevision(accountId: string, id: string): string | null {
  const row = getDb()
    .prepare("SELECT draftRevision FROM messages WHERE accountId = ? AND id = ?")
    .get(accountId, id) as unknown as { draftRevision: string | null } | undefined;
  return row?.draftRevision ?? null;
}

export function getStoredReplyHeaders(
  accountId: string,
  messageId: string,
): { messageIdHeader: string | null; referencesHeader: string | null } {
  const d = getDb();
  const row = d
    .prepare(
      "SELECT messageIdHeader, referencesHeader FROM messages WHERE accountId = ? AND id = ?",
    )
    .get(accountId, messageId) as unknown as
    | { messageIdHeader: string | null; referencesHeader: string | null }
    | undefined;
  return {
    messageIdHeader: row?.messageIdHeader ?? null,
    referencesHeader: row?.referencesHeader ?? null,
  };
}

export function getDraftId(accountId: string, messageId: string): string | null {
  const d = getDb();
  const own = d
    .prepare("SELECT draftId FROM messages WHERE accountId = ? AND id = ?")
    .get(accountId, messageId) as unknown as { draftId: string | null } | undefined;
  return own?.draftId ?? null;
}

export function getDraftForSession(accountId: string, sessionKey: string) {
  const result = getDb()
    .prepare(
      `SELECT m.draftId, m.id AS messageId FROM message_labels ml
     CROSS JOIN messages m ON m.accountId = ml.accountId AND m.id = ml.messageId
     WHERE ml.accountId = ? AND ml.labelId = 'DRAFT' AND m.draftSessionKey = ?
       AND m.draftId IS NOT NULL AND ${NOT_SPAM_TRASH}
     ORDER BY m.date DESC, m.rowid DESC LIMIT 1`,
    )
    .get(accountId, sessionKey) as unknown as { draftId: string; messageId: string } | undefined;
  return result ?? null;
}
