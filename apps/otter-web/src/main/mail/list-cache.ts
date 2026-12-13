import type { MessageSummary } from "@otter/client/mail/types";
import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { queryKeys } from "@otter/client/mail/query-keys";
import type { mailApi } from "@otter/client/mail/api";

export function warmListCache(
  qc: QueryClient,
  batch: Awaited<ReturnType<typeof mailApi.getCachedMessages>>,
  alias?: string,
) {
  // A read, edit or hover prefetch may have started while SQLite was answering.
  for (const { accountId, messageId, detail } of batch.messages) {
    const key = queryKeys.message(accountId, messageId);
    if (!qc.getQueryState(key)) qc.setQueryData(key, detail);
  }
  for (const { accountId, threadId, messages } of batch.threads) {
    const key = queryKeys.thread(accountId, threadId, alias);
    if (!qc.getQueryState(key)) qc.setQueryData(key, messages);
  }
}

export function findCachedThreadId(
  qc: QueryClient,
  accountId: string,
  messageId: string,
): string | null {
  for (const prefix of [
    ["gmail:messages", accountId],
    ["gmail:combinedMessages"],
    ["gmail:searchMessages"],
    ["gmail-search"],
  ] as const) {
    for (const [key, data] of qc.getQueriesData<InfiniteData<{ messages: MessageSummary[] }>>({
      queryKey: prefix,
    })) {
      if (!data?.pages) continue;
      const owner =
        key[0] === "gmail:messages" || key[0] === "gmail:searchMessages" ? key[1] : undefined;
      for (const page of data.pages) {
        const hit = page.messages.find(
          (m) => m.id === messageId && (m.accountId ?? owner) === accountId,
        );
        if (hit) return hit.threadId || hit.id;
      }
    }
  }
  return null;
}
