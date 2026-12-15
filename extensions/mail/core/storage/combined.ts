import type { MessageSummary } from "@otter/contracts/mail-model";
import { type ScopedRule, rulesWhere } from "./scope.ts";
import { getDb } from "./database.ts";
import { threadPageQuery, matchedPage } from "./thread-index.ts";
import { type ThreadRow, rowToThreadSummary } from "./rows.ts";

import { searchMessages } from "./search.ts";

export function getCombinedThreadsByRules(
  rules: ScopedRule[],
  offset: number,
  limit: number,
): { messages: MessageSummary[]; hasMore: boolean } {
  if (rules.length === 0) return { messages: [], hasMore: false };
  if (rules.every((rule) => rule.allOf.includes("DRAFT")))
    return searchMessages("", null, offset, limit, { rules });
  const d = getDb();
  const { clause, params } = rulesWhere(rules);
  const listed = !rules.some((r) => r.allOf.includes("SPAM") || r.allOf.includes("TRASH"));

  const rows = d
    .prepare(
      threadPageQuery(
        matchedPage(
          `
          SELECT DISTINCT m.accountId AS accountId, m.threadId AS threadId
            FROM messages m
           WHERE ${clause}
        `,
          listed,
        ),
        listed,
      ),
    )
    .all(...params, limit + 1, offset) as unknown as ThreadRow[];

  const hasMore = rows.length > limit;
  return { messages: rows.slice(0, limit).map(rowToThreadSummary), hasMore };
}

export function countCombinedByRules(rules: ScopedRule[]): { total: number; unread: number } {
  if (rules.length === 0) return { total: 0, unread: 0 };
  const d = getDb();
  const { clause, params } = rulesWhere(rules);

  const row = d
    .prepare(`
      SELECT COUNT(*) AS total,
             COALESCE(SUM(CASE WHEN EXISTS (
               SELECT 1 FROM message_labels ml
                WHERE ml.accountId = m.accountId AND ml.messageId = m.id AND ml.labelId = 'UNREAD'
             ) THEN 1 ELSE 0 END), 0) AS unread
        FROM messages m
       WHERE ${clause}
    `)
    .get(...params) as { total: number; unread: number } | undefined;

  return { total: row?.total ?? 0, unread: row?.unread ?? 0 };
}
