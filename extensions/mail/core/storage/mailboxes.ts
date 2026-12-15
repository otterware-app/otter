import { ARCHIVE_LABEL_ID } from "@otter/contracts";
import {
  ALL_MAIL_LABEL_ID,
  type MailLabel,
  type MessageSummary,
} from "@otter/contracts/mail-model";
import {
  type MailboxScope,
  scopeWhere,
  NOT_SPAM_TRASH,
  type AliasScope,
  aliasWhere,
  type RestScope,
  anyAliasWhere,
} from "./scope.ts";
import { getDb, inTransaction } from "./database.ts";
import { hasStaleThreads, refreshThreads, kept, threadPageQuery } from "./thread-index.ts";
import { stmt } from "@otter/runtime/sqlite";
import { type ThreadRow, rowToThreadSummary } from "./rows.ts";
import { searchMessages } from "./search.ts";
import { getLabels } from "./labels.ts";

export function getThreadsPage(
  accountId: string,
  labelId: string,
  offset: number,
  limit: number,
  scope?: MailboxScope,
): { messages: MessageSummary[]; hasMore: boolean } {
  if (labelId === "DRAFT")
    return searchMessages("", accountId, offset, limit, { labelId, mailbox: scope });
  const d = getDb();
  if (hasStaleThreads(d)) inTransaction(() => refreshThreads(d));
  const listed = labelId !== "SPAM" && labelId !== "TRASH";
  const own = scope ? scopeWhere(labelId, scope) : null;
  const inLabel =
    labelId === ALL_MAIL_LABEL_ID
      ? ""
      : "AND EXISTS (SELECT 1 FROM message_labels ml WHERE ml.accountId = m.accountId AND ml.messageId = m.id AND ml.labelId = tl.labelId)";
  // A scoped list keeps the threads with a message of its own there. LIMIT 1 keeps SQLite
  // (3.53) from making the EXISTS a join, whose OFFSET would count each matching message.
  const ownSql = own
    ? `AND EXISTS (SELECT 1 FROM messages m
                    WHERE m.accountId = tl.accountId AND m.threadId = tl.threadId
                      ${inLabel} ${kept(listed, "m")} AND ${own.clause} LIMIT 1)`
    : "";
  const rows = stmt(
    d,
    threadPageQuery(
      `
        SELECT tl.accountId AS accountId, tl.threadId AS threadId, tl.sortDate AS sortDate
          FROM thread_labels tl
         WHERE tl.accountId = ? AND tl.labelId = ? ${ownSql}
         ORDER BY tl.sortDate DESC, tl.threadId DESC
         LIMIT ? OFFSET ?
      `,
      listed,
    ),
  ).all(accountId, labelId, ...(own?.params ?? []), limit + 1, offset) as unknown as ThreadRow[];

  const hasMore = rows.length > limit;
  return { messages: rows.slice(0, limit).map(rowToThreadSummary), hasMore };
}

const ALIAS_FOLDERS = ["INBOX", "STARRED", "SENT", "DRAFT", ARCHIVE_LABEL_ID, "SPAM", "TRASH"];

function countWhere(
  accountId: string,
  labelId: string,
  own: { clause: string; params: string[] },
): { total: number; unread: number } {
  const exclusion = labelId === "SPAM" || labelId === "TRASH" ? "" : `AND ${NOT_SPAM_TRASH}`;
  return getDb()
    .prepare(`
      SELECT COUNT(*) AS total, COALESCE(SUM(m.unread), 0) AS unread
        FROM message_labels ml
        JOIN messages m ON m.accountId = ml.accountId AND m.id = ml.messageId
       WHERE ml.accountId = ? AND ml.labelId = ? ${exclusion} AND ${own.clause}
    `)
    .get(accountId, labelId, ...own.params) as unknown as { total: number; unread: number };
}

/** A label's mail as its list shows it: what's in Spam or Trash only in those. */
export function countLabel(accountId: string, labelId: string): { total: number; unread: number } {
  return countWhere(accountId, labelId, { clause: "1", params: [] });
}

export function getAliasLabels(accountId: string, alias: AliasScope): MailLabel[] {
  const parent = new Set(getLabels(accountId).map((l) => l.id));
  return ALIAS_FOLDERS.filter((id) => parent.has(id)).map((id) => {
    const { total, unread } = countWhere(accountId, id, aliasWhere(id, alias));
    return { id, name: id, type: "system", unread, total };
  });
}

/**
 * The parent's folders, counting without its alias mailboxes' mail. The server counts what
 * isn't cached yet too, so theirs is taken off its counts rather than counted afresh.
 */
export function withoutAliasMail(
  accountId: string,
  labels: MailLabel[],
  rest: RestScope,
): MailLabel[] {
  return labels.map((label) => {
    if (!ALIAS_FOLDERS.includes(label.id)) return label;
    const theirs = countWhere(accountId, label.id, anyAliasWhere(label.id, rest));
    return {
      ...label,
      ...(label.unread !== undefined ? { unread: Math.max(0, label.unread - theirs.unread) } : {}),
      ...(label.total !== undefined ? { total: Math.max(0, label.total - theirs.total) } : {}),
    };
  });
}
