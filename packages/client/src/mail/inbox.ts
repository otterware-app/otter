import { useEffect, useState } from "react";
import {
  useQueries,
  useInfiniteQuery,
  infiniteQueryOptions,
  type InfiniteData,
} from "@tanstack/react-query";
import {
  mailApi,
  type CombinedCounts,
  type MailSearchResult,
  type ListMessagesResult,
} from "./api.ts";
import { type CombinedRule } from "./types.ts";
import { STALE_TIME, queryKeys, type SearchScope } from "./query-keys.ts";
import { useMailSearchProfile } from "./search-profile.ts";

/** A mailbox's list, page by page: what `useMessages` shows, and what a route prefetches. */
export function messagesQuery(
  accountId: string,
  labelId?: string,
  alias?: string,
  scopeKey?: string,
) {
  const key = queryKeys.messages(accountId, labelId, alias);
  return infiniteQueryOptions({
    queryKey: scopeKey ? ([...key, { scopeKey }] as const) : key,
    queryFn: ({ pageParam }: { pageParam: string | undefined }) => {
      return mailApi.listMessages({
        accountId,
        labelIds: labelId ? [labelId] : undefined,
        alias,
        pageToken: pageParam,
        maxResults: 50,
      });
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage: ListMessagesResult) => lastPage.nextPageToken,
    staleTime: STALE_TIME,
    gcTime: 2 * 60 * 1000,
  });
}

export function useMessages(accountId: string | null, labelId?: string, alias?: string) {
  return useInfiniteQuery({
    ...messagesQuery(accountId ?? "", labelId, alias),
    enabled: accountId != null,
  });
}

export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

export function useSearchMessages(
  q: string,
  accountId: string | null,
  enabled = true,
  scope?: SearchScope,
) {
  const profile = useMailSearchProfile();
  const queryKey = [...queryKeys.search(accountId ?? "", q, scope), profile?.scopeKey] as const;
  const hasFilters = Boolean(
    scope?.unread ||
    scope?.starred ||
    scope?.important ||
    scope?.hasAttachments ||
    scope?.withinDays,
  );
  return useInfiniteQuery<
    ListMessagesResult,
    Error,
    InfiniteData<ListMessagesResult>,
    typeof queryKey,
    string | undefined
  >({
    queryKey,
    queryFn: ({ pageParam }) => {
      return mailApi.searchMessages({
        q,
        accountId: accountId ?? undefined,
        labelId: scope?.labelId,
        rules: scope?.rules,
        unread: scope?.unread,
        starred: scope?.starred,
        important: scope?.important,
        hasAttachments: scope?.hasAttachments,
        withinDays: scope?.withinDays,
        pageToken: pageParam,
        maxResults: 50,
      });
    },
    initialPageParam: undefined,
    getNextPageParam: (lastPage) => lastPage.nextPageToken,
    enabled: enabled && !!profile && (q.trim().length > 0 || hasFilters),
    staleTime: STALE_TIME,
  });
}

export function useMailSearch(q: string, accountIds: string[], enabled = true, localOnly = false) {
  const profile = useMailSearchProfile();
  return useInfiniteQuery<
    MailSearchResult,
    Error,
    InfiniteData<MailSearchResult>,
    readonly unknown[],
    Record<string, string | null> | undefined
  >({
    queryKey: [
      "gmail-search",
      localOnly ? "local" : "remote",
      q,
      [...accountIds].sort(),
      profile?.scopeKey,
    ],
    queryFn: ({ pageParam }) => {
      return mailApi.gmailSearch({ q, accountIds, cursors: pageParam, localOnly });
    },
    initialPageParam: undefined,
    getNextPageParam: (last) => last.cursors,
    enabled: enabled && !!profile && q.trim().length > 0 && accountIds.length > 0,
    staleTime: localOnly ? STALE_TIME : 60_000,
  });
}

export function useCombinedMessages(rules: CombinedRule[], enabled = true) {
  return useInfiniteQuery<
    ListMessagesResult,
    Error,
    InfiniteData<ListMessagesResult>,
    ReturnType<typeof queryKeys.combinedMessages>,
    string | undefined
  >({
    queryKey: queryKeys.combinedMessages(rules),
    queryFn: ({ pageParam }) => {
      return mailApi.listCombinedMessages({
        rules,
        pageToken: pageParam,
        maxResults: 50,
      });
    },
    initialPageParam: undefined,
    getNextPageParam: (lastPage) => lastPage.nextPageToken,
    enabled: enabled && rules.length > 0,
    staleTime: STALE_TIME,
  });
}

/** Each list's conversations and unread ones, in the order given; an empty list has none. */
export function useCombinedCounts(lists: CombinedRule[][]): CombinedCounts[] {
  const asked = new Map(lists.filter((r) => r.length > 0).map((r) => [JSON.stringify(r), r]));
  const results = useQueries({
    queries: [...asked.values()].map((rules) => ({
      queryKey: queryKeys.combinedCounts(rules),
      queryFn: () => mailApi.countCombinedMessages({ rules }),
      staleTime: STALE_TIME,
    })),
  });
  const keys = [...asked.keys()];
  return lists.map(
    (rules) => results[keys.indexOf(JSON.stringify(rules))]?.data ?? { total: 0, unread: 0 },
  );
}
