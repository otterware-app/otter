import type { MessageSummary, CombinedRule } from "@otter/contracts/mail-model";
import { type AliasScope, aliasWhere, NOT_SPAM_TRASH } from "./scope.ts";
import { getDb } from "./database.ts";
import { threadPageQuery, matchedPage } from "./thread-index.ts";
import { type ThreadRow, rowToThreadSummary } from "./rows.ts";

export const HAS_LABEL =
  "EXISTS (SELECT 1 FROM message_labels ml WHERE ml.accountId = m.accountId AND ml.messageId = m.id AND ml.labelId = ?)";

/** A combined list's rule, an alias mailbox's with what tells its mail apart. */
export type ScopedRule = CombinedRule & { scope?: AliasScope };

export function rulesWhere(rules: ScopedRule[]): { clause: string; params: string[] } {
  const parts: string[] = [];
  const params: string[] = [];
  for (const rule of rules) {
    const sub: string[] = ["m.accountId = ?"];
    params.push(rule.accountId);
    if (rule.scope) {
      const own = aliasWhere(rule.allOf[0], rule.scope);
      sub.push(own.clause);
      params.push(...own.params);
    }
    for (const labelId of rule.allOf) {
      sub.push(HAS_LABEL);
      params.push(labelId);
    }
    // Gmail semantics: spam/trash only surface when a rule asks for them.
    if (!rule.allOf.includes("SPAM") && !rule.allOf.includes("TRASH")) {
      sub.push(NOT_SPAM_TRASH);
    }
    if (rule.noneOf.length > 0) {
      sub.push(
        `NOT EXISTS (SELECT 1 FROM message_labels ml WHERE ml.accountId = m.accountId AND ml.messageId = m.id AND ml.labelId IN (${rule.noneOf.map(() => "?").join(", ")}))`,
      );
      params.push(...rule.noneOf);
    }
    parts.push(`(${sub.join(" AND ")})`);
  }
  return { clause: parts.join(" OR "), params };
}

/**
 * Combined-view query: one row per thread having any message matching any of
 * the given per-account rules. Label ids are exact and account-scoped, so the
 * same label *name* in two accounts stays two distinct choices.
 */
export function getCombinedThreadsByRules(
  rules: ScopedRule[],
  offset: number,
  limit: number,
): { messages: MessageSummary[]; hasMore: boolean } {
  if (rules.length === 0) return { messages: [], hasMore: false };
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
          rules.every((r) => r.allOf.includes("DRAFT")),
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
