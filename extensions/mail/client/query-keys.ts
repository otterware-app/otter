import { connectionAccountsKey } from "@otter/client/connections";
import { type QueryClient } from "@tanstack/react-query";
import { type CombinedRule } from "./types.ts";

export const STALE_TIME = 30_000;

export function invalidateMailCaches(qc: QueryClient): void {
  for (const key of [
    "gmail:message",
    "gmail-search",
    "gmail:messages",
    "gmail:combinedMessages",
    "gmail:combinedCounts",
    "gmail:searchMessages",
    "gmail:thread",
    "gmail:labels",
  ]) {
    void qc.invalidateQueries({ queryKey: [key] });
  }
}

// An alias mailbox's keys extend its account's, so prefix invalidations and patches reach them.
export const queryKeys = {
  accounts: () => connectionAccountsKey,
  labels: (accountId: string) => ["gmail:labels", accountId] as const,
  aliasLabels: (accountId: string, alias: string) => ["gmail:labels", accountId, alias] as const,
  messages: (accountId: string, labelId?: string, alias?: string) =>
    alias
      ? (["gmail:messages", accountId, labelId, alias] as const)
      : (["gmail:messages", accountId, labelId] as const),
  search: (accountId: string, q: string, scope?: SearchScope | null) =>
    ["gmail:searchMessages", accountId, q, scope ?? null] as const,
  message: (accountId: string, messageId: string) =>
    ["gmail:message", accountId, messageId] as const,
  thread: (accountId: string, threadId: string, alias?: string) =>
    alias
      ? (["gmail:thread", accountId, threadId, alias] as const)
      : (["gmail:thread", accountId, threadId] as const),
  combinedMessages: (rules: CombinedRule[]) => ["gmail:combinedMessages", rules] as const,
  combinedCounts: (rules: CombinedRule[]) => ["gmail:combinedCounts", rules] as const,
};

export type SearchScope = {
  labelId?: string;
  rules?: CombinedRule[];
  unread?: boolean;
  starred?: boolean;
  important?: boolean;
  hasAttachments?: boolean;
  withinDays?: number;
};
