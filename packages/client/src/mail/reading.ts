import { useQuery, useQueries, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { mailApi, type GetThreadOptions } from "./api.ts";
import { cachedMailboxSource } from "./selection.ts";
import { type MessageDetail, type MessageSummary } from "./types.ts";
import { STALE_TIME, queryKeys } from "./query-keys.ts";

export function threadQuery(
  accountId: string,
  threadId: string,
  alias?: string,
  options?: GetThreadOptions,
) {
  const baseKey = queryKeys.thread(accountId, threadId, alias);
  return {
    queryKey: options?.hydrate
      ? [...baseKey, "hydrate", options.messageId ?? "", ...(options.fullThread ? ["full"] : [])]
      : options?.messageId
        ? [...baseKey, options.messageId]
        : baseKey,
    queryFn: () => mailApi.getThread(accountId, threadId, alias, options),
    staleTime: STALE_TIME,
    gcTime: 2 * 60 * 1000,
  };
}

export function useThread(
  accountId: string | null,
  threadId: string | null,
  alias?: string,
  options?: GetThreadOptions,
) {
  const client = useQueryClient();
  const query = threadQuery(accountId ?? "", threadId ?? "", alias, options);
  // Resetting the cache can refetch an active notification before its reader rerenders.
  const source = accountId && options?.hydrate ? cachedMailboxSource(client, accountId) : undefined;
  return useQuery<MessageSummary[]>({
    ...query,
    queryKey: source ? [...query.queryKey, source] : query.queryKey,
    queryFn: () => {
      if (source && accountId && cachedMailboxSource(client, accountId) !== source)
        throw new Error("This mailbox changed.");
      return query.queryFn();
    },
    enabled: accountId != null && threadId != null,
  });
}

export function useThreads(
  threads: { accountId: string; threadId: string }[],
  alias?: string,
): Map<string, MessageSummary[]> {
  const results = useQueries({
    queries: threads.map((t) => ({
      queryKey: queryKeys.thread(t.accountId, t.threadId, alias),
      queryFn: () => mailApi.getThread(t.accountId, t.threadId, alias),
      staleTime: STALE_TIME,
    })),
  });
  const byKey = new Map<string, MessageSummary[]>();
  threads.forEach((t, i) => {
    const data = results[i]?.data as MessageSummary[] | undefined;
    if (data) byKey.set(`${t.accountId}:${t.threadId}`, data);
  });
  return byKey;
}

/** Fetched when asked for (Outlook asks Graph), not with every conversation shown. */
export function webLinkQuery(accountId: string, threadId: string, messageId: string) {
  return {
    queryKey: ["gmail:webLink", accountId, threadId, messageId] as const,
    queryFn: () => mailApi.getWebLink(accountId, threadId, messageId),
    staleTime: STALE_TIME,
  };
}

export function messageQuery(accountId: string, messageId: string) {
  return {
    queryKey: queryKeys.message(accountId, messageId),
    queryFn: () => mailApi.getMessage(accountId, messageId),
    staleTime: STALE_TIME,
    gcTime: 2 * 60 * 1000,
    // Core already gives it a deadline and retries what's worth it: past that, the reader offers Retry.
    retry: false,
  };
}

/**
 * Speculatively fetches a message on hover in the `"prefetch"` lane without occupying
 * TanStack Query's in-flight slot, so clicking the row before prefetch finishes still
 * starts an immediate `"opened"` read.
 */
export async function prefetchMessage(
  qc: QueryClient,
  accountId: string,
  messageId: string,
): Promise<void> {
  // Register even a cold row without claiming the reader's fetch. Eviction or any update,
  // including an optimistic edit in the same millisecond, replaces this exact state.
  const { queryKey, state } = qc.getQueryCache().build(qc, messageQuery(accountId, messageId));
  const fresh =
    state.data !== undefined &&
    !state.isInvalidated &&
    Date.now() - state.dataUpdatedAt < STALE_TIME;
  if (fresh || state.fetchStatus !== "idle") return;
  try {
    const detail = await mailApi.getMessage(accountId, messageId, { prefetch: true });
    if (qc.getQueryState(queryKey) === state) qc.setQueryData(queryKey, detail);
  } catch {
    // Hover prefetch is best-effort; opening the row surfaces any real error.
  }
}

export function useMessage(accountId: string | null, messageId: string | null) {
  return useQuery<MessageDetail | null>({
    ...messageQuery(accountId ?? "", messageId ?? ""),
    enabled: accountId != null && messageId != null,
  });
}
