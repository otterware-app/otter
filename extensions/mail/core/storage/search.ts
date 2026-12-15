import { ALL_MAIL_LABEL_ID, type MessageSummary } from "@otter/contracts/mail-model";
import {
  type MailboxScope,
  NOT_SPAM_TRASH,
  scopeWhere,
  type ScopedRule,
  rulesWhere,
  HAS_LABEL,
} from "./scope.ts";
import { getDb } from "./database.ts";
import { stmt } from "@otter/runtime/sqlite";
import { SUMMARY_COLUMNS, type MessageRow, rowToSummary } from "./rows.ts";

function toFtsMatch(query: string, columns?: readonly string[]): string | null {
  const tokens = query
    .split(/\s+/)
    .map((t) => t.replace(/"/g, ""))
    .filter((t) => t.length > 0);
  if (tokens.length === 0) return null;
  const expr = tokens.map((t, i) => `"${t}"${i === tokens.length - 1 ? "*" : ""}`).join(" ");
  return columns?.length ? `{${columns.join(" ")}} : (${expr})` : expr;
}

const FREE_TEXT_FTS_COLUMNS = ["subject", "fromName", "fromEmail", "snippet", "bodyText"] as const;

const RECIPIENT_FTS_COLUMNS = ["toField", "cc"] as const;

export type SearchScope = {
  excludeAccounts?: string[];
  /** Also match operator-only searches whose predicate runs on the candidates. */
  postFilter?: boolean;
  labelId?: string;
  mailbox?: MailboxScope;
  rules?: ScopedRule[];
  recipientQuery?: string;
  unread?: boolean;
  starred?: boolean;
  important?: boolean;
  hasAttachments?: boolean;
  withinDays?: number;
  includeSpamTrash?: boolean;
};

/**
 * Local message-level search; accountId null searches every account. The scope
 * restricts results to the current view and/or structured filters — filters
 * work with an empty query too (browse-the-view-filtered), so the FTS match is
 * an optional condition rather than the query's spine.
 */
export function searchMessages(
  queryText: string,
  accountId: string | null,
  offset: number,
  limit: number,
  scope?: SearchScope,
): { messages: MessageSummary[]; hasMore: boolean } {
  const drafts = scope?.rules
    ? scope.rules.every((rule) => rule.allOf.includes("DRAFT"))
    : scope?.labelId === "DRAFT";
  const match = toFtsMatch(
    queryText,
    drafts ? [...FREE_TEXT_FTS_COLUMNS, "toField", "cc"] : FREE_TEXT_FTS_COLUMNS,
  );
  const recipientMatch = scope?.recipientQuery
    ? toFtsMatch(scope.recipientQuery, RECIPIENT_FTS_COLUMNS)
    : null;
  const hasFilters = Boolean(
    scope?.rules?.length ||
    scope?.postFilter ||
    recipientMatch ||
    scope?.labelId ||
    scope?.unread ||
    scope?.starred ||
    scope?.important ||
    scope?.hasAttachments ||
    scope?.withinDays ||
    scope?.includeSpamTrash,
  );
  if (!match && !hasFilters) return { messages: [], hasMore: false };
  if (scope?.rules && scope.rules.length === 0) return { messages: [], hasMore: false };
  const d = getDb();
  const listed =
    !scope?.includeSpamTrash && scope?.labelId !== "SPAM" && scope?.labelId !== "TRASH";
  const conds: string[] = [];
  const params: (string | number)[] = [];
  if (match) {
    conds.push("m.rowid IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)");
    params.push(match);
  }
  if (recipientMatch) {
    conds.push("m.rowid IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?)");
    params.push(recipientMatch);
  }
  if (accountId) {
    conds.push("m.accountId = ?");
    params.push(accountId);
  }
  if (scope?.excludeAccounts?.length) {
    conds.push("m.accountId NOT IN (SELECT value FROM json_each(?))");
    params.push(JSON.stringify(scope.excludeAccounts));
  }
  if (scope?.rules) {
    const { clause, params: ruleParams } = rulesWhere(scope.rules);
    conds.push(`(${clause})`);
    params.push(...ruleParams);
  } else if (scope?.labelId && scope.labelId !== ALL_MAIL_LABEL_ID) {
    conds.push(HAS_LABEL);
    params.push(scope.labelId);
    if (listed) conds.push(NOT_SPAM_TRASH);
  } else if (listed) {
    conds.push(NOT_SPAM_TRASH);
  }
  if (scope?.mailbox) {
    const own = scopeWhere(scope.labelId, scope.mailbox);
    conds.push(own.clause);
    params.push(...own.params);
  }
  if (scope?.unread) conds.push("m.unread = 1");
  if (scope?.starred) conds.push("m.starred = 1");
  if (scope?.important) {
    conds.push(HAS_LABEL);
    params.push("IMPORTANT");
  }
  if (scope?.hasAttachments) conds.push("m.hasAttachments = 1");
  if (scope?.withinDays) {
    conds.push("m.date >= ?");
    params.push(Date.now() - scope.withinDays * 86_400_000);
  }
  // Most mailboxes have few drafts. Start with their label index, even for the last page.
  let source = "messages m";
  if (drafts) {
    source =
      "message_labels d CROSS JOIN messages m ON m.accountId = d.accountId AND m.id = d.messageId";
    conds.push("d.labelId = 'DRAFT'");
    if (scope?.rules) {
      conds.push("d.accountId IN (SELECT value FROM json_each(?))");
      params.push(JSON.stringify(scope.rules.map((r) => r.accountId)));
    }
  }
  const where = conds.length > 0 ? conds.join(" AND ") : "1";
  const context = drafts
    ? ` , EXISTS (SELECT 1 FROM messages other WHERE other.accountId=m.accountId
      AND other.threadId=m.threadId AND other.id<>m.id AND NOT EXISTS
      (SELECT 1 FROM message_labels ml WHERE ml.accountId=other.accountId AND ml.messageId=other.id AND ml.labelId='DRAFT')) AS draftInThread`
    : "";
  const rows = stmt(
    d,
    `
      SELECT ${SUMMARY_COLUMNS}${context} FROM ${source}
      WHERE ${where}
      ORDER BY m.date DESC, m.rowid DESC
      LIMIT ? OFFSET ?
    `,
  ).all(...params, limit + 1, offset) as unknown as (MessageRow & { draftInThread?: number })[];
  const hasMore = rows.length > limit;
  return {
    messages: rows
      .slice(0, limit)
      .map((row) =>
        row.draftInThread ? { ...rowToSummary(row), draftInThread: true } : rowToSummary(row),
      ),
    hasMore,
  };
}
