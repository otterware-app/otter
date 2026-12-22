import * as Effect from "effect/Effect";
import { type ScopedRule, rulesWhere } from "./scope.ts";
import { getDb } from "./database.ts";
import { threadPageQuery, matchedPage } from "./thread-index.ts";
import { searchMessages } from "./search.ts";
import { readThreads, readTotals, rowToThreadSummary } from "./rows.ts";

export const getCombinedThreadsByRules = Effect.fnUntraced(function* (
  rules: ScopedRule[],
  offset: number,
  limit: number,
) {
  const sql = yield* getDb;
  if (rules.length === 0) return { messages: [], hasMore: false };
  if (rules.every((rule) => rule.allOf.includes("DRAFT")))
    return yield* searchMessages("", null, offset, limit, { rules });

  const { clause, params } = rulesWhere(rules);
  const listed = !rules.some((r) => r.allOf.includes("SPAM") || r.allOf.includes("TRASH"));

  const rows = yield* readThreads(
    yield* sql.unsafe(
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
      [...params, limit + 1, offset],
    ),
  );

  const hasMore = rows.length > limit;
  return { messages: rows.slice(0, limit).map(rowToThreadSummary), hasMore };
});

export const countCombinedByRules = Effect.fnUntraced(function* (rules: ScopedRule[]) {
  const sql = yield* getDb;
  if (rules.length === 0) return { total: 0, unread: 0 };

  const { clause, params } = rulesWhere(rules);

  const [row] = yield* readTotals(
    yield* sql.unsafe(
      `
      SELECT COUNT(*) AS total,
             COALESCE(SUM(CASE WHEN EXISTS (
               SELECT 1 FROM message_labels ml
                WHERE ml.accountId = m.accountId AND ml.messageId = m.id AND ml.labelId = 'UNREAD'
             ) THEN 1 ELSE 0 END), 0) AS unread
        FROM messages m
       WHERE ${clause}
    `,
      [...params],
    ),
  );

  return { total: row?.total ?? 0, unread: row?.unread ?? 0 };
});
