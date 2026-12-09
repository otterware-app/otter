import { useCallback, useEffect, useRef, useState } from "react";
import {
  useQuery,
  useQueries,
  useMutation,
  useInfiniteQuery,
  useQueryClient,
  infiniteQueryOptions,
  queryOptions,
  type InfiniteData,
} from "@tanstack/react-query";
import {
  inThreadChange,
  isFolderLabel,
  landLabelChange,
  type ResourceKind,
} from "@otter/contracts";
import { listen } from "../bridge.ts";
import { host } from "../host.ts";
import {
  mailApi,
  type AddImapAccountParams,
  type GetThreadOptions,
  type ModifyMessageParams,
  type ModifyThreadParams,
  type SendMessageParams,
} from "./api.ts";
import { ALL_MAIL_LABEL_ID } from "./label-names.ts";
import { PENDING_LABEL_PREFIX } from "./label-tree.ts";
import type {
  ContactSuggestion,
  MailAccount,
  MailLabel,
  MessageDetail,
  MessageSummary,
  SyncStatus,
  CombinedRule,
} from "./types.ts";
import type {
  CombinedCounts,
  MailSearchResult,
  ListMessagesResult,
  UpdateAccountParams,
} from "./api.ts";
import { registerUndo, clearUndo, isPureMarkRead, isQuiet, type ActionSummary } from "./undo.ts";
import { summarizeLabelChange } from "./action-summary.ts";

const STALE_TIME = 30_000;

export const MAY_HAVE_BEEN_SENT = "May have been sent. Check Sent before sending again.";

function describeWriteError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const message = raw.replace(/^Error invoking remote method '[^']*':\s*/, "");
  if (/unauthorized|oauth|signed out of google/i.test(message)) {
    return "Google sign-in expired for this account. Sign in again in Settings → Accounts.";
  }
  const reason = message.match(/Gmail API error: \d+[^:]*:\s*(.+)$/s)?.[1];
  return `Couldn't save the change: ${reason ?? message}`;
}

/** The renderer bridge gives up after 5s. The backend mirrors label writes
 *  locally before calling Gmail and finishes slow ones in the background
 *  (broadcasting `gmail:write-failed` if that fails), so a timeout is not a
 *  failure — keep the optimistic state instead of rolling it back. */
function isIpcTimeout(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /Request timeout/i.test(message);
}

function invalidateMailCaches(qc: ReturnType<typeof useQueryClient>): void {
  for (const key of [
    "gmail:message",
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

/** Surfaces label writes that failed after the backend had already answered
 *  (finished in the background past the IPC budget) and refetches so the
 *  reverted local state shows. Mount once, in the main window. */
export function useWriteFailureToasts(): void {
  const qc = useQueryClient();
  useEffect(() => {
    const offWrite = listen("gmail:write-failed", (params: unknown) => {
      const p = params as { message?: string } | undefined;
      host().notice({
        tone: "error",
        title: describeWriteError(new Error(p?.message ?? "Unknown error")),
      });
      invalidateMailCaches(qc);
    });
    const offSend = listen("gmail:send-failed", (params: unknown) => {
      const p = params as
        | { subject?: string; reason?: string; savedToDrafts?: boolean; uncertain?: boolean }
        | undefined;
      const what = p?.subject ? `“${p.subject}”` : "your message";
      if (p?.uncertain) {
        host().notice({ tone: "warning", title: MAY_HAVE_BEEN_SENT, body: p.subject, timeout: 0 });
        invalidateMailCaches(qc);
        return;
      }
      host().notice({
        tone: "error",
        title: p?.savedToDrafts
          ? `Couldn't send ${what}. It's back in Drafts`
          : `Couldn't send ${what}`,
        body: p?.reason,
      });
      invalidateMailCaches(qc);
    });
    const offSchedule = listen("gmail:schedule-failed", () => {
      host().notice({
        tone: "error",
        title: "Scheduled mail needs attention",
        body: "Open Scheduled & snoozed to review or recover it.",
      });
      invalidateMailCaches(qc);
    });
    return () => {
      offWrite();
      offSend();
      offSchedule();
    };
  }, [qc]);
}

export function useExternalMailChanges(): void {
  const qc = useQueryClient();
  useEffect(() => listen("gmail:mail-changed", () => invalidateMailCaches(qc)), [qc]);
}

// An alias mailbox's keys extend its account's, so prefix invalidations and patches reach them.
export const queryKeys = {
  accounts: () => ["gmail:accounts"] as const,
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

export function useAccounts() {
  const qc = useQueryClient();

  // Account edits (name/color) can happen in the Settings window, which has its
  // own QueryClient — listen for the backend broadcast so every window refreshes.
  useEffect(() => {
    const unsubscribe = listen("gmail:accounts-changed", () => {
      void qc.invalidateQueries({ queryKey: queryKeys.accounts() });
    });
    return unsubscribe;
  }, [qc]);

  return useQuery(accountsQuery());
}

export const accountsQuery = () =>
  queryOptions<MailAccount[]>({
    queryKey: queryKeys.accounts(),
    queryFn: () => {
      console.log("[hooks:useAccounts] fetching accounts");
      return mailApi.listAccounts();
    },
    staleTime: STALE_TIME,
  });

function withAliasPicture(
  pictures: Record<string, string> | undefined,
  { address, picture }: { address: string; picture: string },
): Record<string, string> | undefined {
  const { [address.toLowerCase()]: _, ...others } = pictures ?? {};
  const next = picture ? { ...others, [address.toLowerCase()]: picture } : others;
  return Object.keys(next).length > 0 ? next : undefined;
}

export function useUpdateAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (params: UpdateAccountParams) => {
      console.log("[hooks:useUpdateAccount] updating account", {
        ...params,
        customPicture: params.customPicture && "(picture)",
        aliasPicture: params.aliasPicture && "(picture)",
      });
      return mailApi.updateAccount(params);
    },
    onMutate: async (params) => {
      await qc.cancelQueries({ queryKey: queryKeys.accounts() });
      const prev = qc.getQueryData<MailAccount[]>(queryKeys.accounts());
      qc.setQueryData<MailAccount[]>(queryKeys.accounts(), (accounts) =>
        (accounts ?? []).map((a) =>
          a.id === params.accountId
            ? {
                ...a,
                displayName: params.displayName !== undefined ? params.displayName : a.displayName,
                color: params.color !== undefined ? params.color : a.color,
                customPicture:
                  params.customPicture !== undefined
                    ? params.customPicture || undefined
                    : a.customPicture,
                signature: params.signature !== undefined ? params.signature : a.signature,
                sendAs: params.sendAs !== undefined ? params.sendAs : a.sendAs,
                aliasMailboxes:
                  params.aliasMailboxes !== undefined ? params.aliasMailboxes : a.aliasMailboxes,
                aliasPictures: params.aliasPicture
                  ? withAliasPicture(a.aliasPictures, params.aliasPicture)
                  : a.aliasPictures,
              }
            : a,
        ),
      );
      return { prev };
    },
    onError: (_err, _vars, context) => {
      if (context?.prev) qc.setQueryData(queryKeys.accounts(), context.prev);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.accounts() });
    },
  });
}

export function useLabels(accountId: string | null, alias?: string) {
  return useQuery<MailLabel[]>({
    queryKey: alias
      ? queryKeys.aliasLabels(accountId ?? "", alias)
      : queryKeys.labels(accountId ?? ""),
    queryFn: () => {
      console.log("[hooks:useLabels] fetching labels", { accountId, alias: Boolean(alias) });
      return mailApi.listLabels(accountId!, alias);
    },
    enabled: accountId != null,
    staleTime: STALE_TIME,
  });
}

export function useCreateLabel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, name }: { accountId: string; name: string }) => {
      console.log("[hooks:useCreateLabel] creating label", { accountId, name });
      return mailApi.createLabel(accountId, name);
    },
    onMutate: async ({ accountId, name }) => {
      await qc.cancelQueries({ queryKey: queryKeys.labels(accountId) });
      const prev = qc.getQueryData<MailLabel[]>(queryKeys.labels(accountId));
      qc.setQueryData<MailLabel[]>(queryKeys.labels(accountId), (old) => [
        ...(old ?? []),
        { id: `${PENDING_LABEL_PREFIX}${name}`, name, type: "user" },
      ]);
      return { prev };
    },
    onError: (_err, { accountId }, context) => {
      if (context?.prev) qc.setQueryData(queryKeys.labels(accountId), context.prev);
    },
    onSettled: (_data, _err, { accountId }) => {
      void qc.invalidateQueries({ queryKey: queryKeys.labels(accountId) });
    },
  });
}

export function useUpdateLabel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (params: {
      accountId: string;
      labelId: string;
      name?: string;
      color?: { backgroundColor: string; textColor: string };
    }) => {
      console.log("[hooks:useUpdateLabel]", params);
      return mailApi.updateLabel(params);
    },
    onMutate: async ({ accountId, labelId, name, color }) => {
      await qc.cancelQueries({ queryKey: queryKeys.labels(accountId) });
      const prev = qc.getQueryData<MailLabel[]>(queryKeys.labels(accountId));
      qc.setQueryData<MailLabel[]>(queryKeys.labels(accountId), (old) => {
        if (!old) return old;
        const source = old.find((l) => l.id === labelId);
        if (!source) return old;
        const oldName = source.name;
        return old.map((l) => {
          if (l.id === labelId)
            return { ...l, ...(name ? { name } : {}), ...(color ? { color } : {}) };
          if (name && l.name.startsWith(`${oldName}/`)) {
            return { ...l, name: `${name}${l.name.slice(oldName.length)}` };
          }
          return l;
        });
      });
      return { prev };
    },
    onError: (_err, { accountId }, context) => {
      if (context?.prev) qc.setQueryData(queryKeys.labels(accountId), context.prev);
    },
    onSettled: (_data, _err, { accountId }) => {
      void qc.invalidateQueries({ queryKey: queryKeys.labels(accountId) });
    },
  });
}

export function useDeleteLabel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, labelId }: { accountId: string; labelId: string }) => {
      console.log("[hooks:useDeleteLabel]", { accountId, labelId });
      return mailApi.deleteLabel(accountId, labelId);
    },
    onMutate: async ({ accountId, labelId }) => {
      await qc.cancelQueries({ queryKey: queryKeys.labels(accountId) });
      const prev = qc.getQueryData<MailLabel[]>(queryKeys.labels(accountId));
      qc.setQueryData<MailLabel[]>(queryKeys.labels(accountId), (old) =>
        old?.filter((l) => l.id !== labelId),
      );
      return { prev };
    },
    onError: (_err, { accountId }, context) => {
      if (context?.prev) qc.setQueryData(queryKeys.labels(accountId), context.prev);
    },
    onSettled: (_data, _err, { accountId }) => {
      void qc.invalidateQueries({ queryKey: queryKeys.labels(accountId) });
      void qc.invalidateQueries({ queryKey: ["gmail:combinedCounts"] });
    },
  });
}

export function usePruneThreadRows() {
  const qc = useQueryClient();
  return (accountId: string, threadId: string) => {
    const inThread = (m: MessageSummary) =>
      (m.threadId || m.id) === threadId && (m.accountId ?? accountId) === accountId;
    const prune = (old: InfiniteData<ListMessagesResult> | undefined) =>
      removeMessagesFromInfiniteData(old, inThread);
    for (const [key] of qc.getQueriesData({ queryKey: ["gmail:messages", accountId] })) {
      qc.setQueryData(key, prune);
    }
    for (const [key] of qc.getQueriesData({ queryKey: ["gmail:combinedMessages"] })) {
      qc.setQueryData(key, prune);
    }
  };
}

/** A mailbox's list, page by page: what `useMessages` shows, and what a route prefetches. */
export const messagesQuery = (accountId: string, labelId?: string, alias?: string) =>
  infiniteQueryOptions({
    queryKey: queryKeys.messages(accountId, labelId, alias),
    queryFn: ({ pageParam }: { pageParam: string | undefined }) => {
      console.log("[hooks:useMessages] fetching messages", {
        accountId,
        labelId,
        alias: Boolean(alias),
        pageToken: pageParam,
      });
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

export type SearchScope = {
  labelId?: string;
  rules?: CombinedRule[];
  unread?: boolean;
  starred?: boolean;
  important?: boolean;
  hasAttachments?: boolean;
  withinDays?: number;
};

export function useSearchMessages(
  q: string,
  accountId: string | null,
  enabled = true,
  scope?: SearchScope,
) {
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
    ReturnType<typeof queryKeys.search>,
    string | undefined
  >({
    queryKey: queryKeys.search(accountId ?? "", q, scope),
    queryFn: ({ pageParam }) => {
      console.log("[hooks:useSearchMessages] searching", {
        accountId,
        q,
        scope,
        pageToken: pageParam,
      });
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
    enabled: enabled && (q.trim().length > 0 || hasFilters),
    staleTime: STALE_TIME,
  });
}

export function useMailSearch(q: string, accountIds: string[], enabled = true, localOnly = false) {
  return useInfiniteQuery<
    MailSearchResult,
    Error,
    InfiniteData<MailSearchResult>,
    readonly unknown[],
    Record<string, string | null> | undefined
  >({
    queryKey: ["gmail-search", localOnly ? "local" : "remote", q, [...accountIds].sort().join(",")],
    queryFn: ({ pageParam }) => {
      console.log("[hooks:useMailSearch]", {
        q,
        accounts: accountIds.length,
        paged: Boolean(pageParam),
        localOnly,
      });
      return mailApi.gmailSearch({ q, accountIds, cursors: pageParam, localOnly });
    },
    initialPageParam: undefined,
    getNextPageParam: (last) => last.cursors,
    enabled: enabled && q.trim().length > 0 && accountIds.length > 0,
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
      console.log("[hooks:useCombinedMessages] fetching", {
        ruleCount: rules.length,
        pageToken: pageParam,
      });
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

export function useAllAccountLabels(
  accountIds: string[],
  enabled = true,
): { accountId: string; labels: MailLabel[]; isLoading: boolean }[] {
  const results = useQueries({
    queries: accountIds.map((id) => ({
      queryKey: queryKeys.labels(id),
      queryFn: () => mailApi.listLabels(id),
      enabled,
      staleTime: STALE_TIME,
    })),
  });
  return accountIds.map((id, i) => ({
    accountId: id,
    labels: (results[i]?.data as MailLabel[] | undefined) ?? [],
    isLoading: results[i]?.isLoading ?? false,
  }));
}

export function useLabelResolver(
  accountIds: string[],
): (accountId: string | undefined, labelId: string) => MailLabel | undefined {
  const key = accountIds.join("\n");
  const combine = useCallback(
    (results: { data: MailLabel[] | undefined }[]) => {
      const ids = key.split("\n");
      const map = new Map<string, MailLabel>();
      results.forEach((r, i) => {
        for (const label of r.data ?? []) map.set(`${ids[i]}:${label.id}`, label);
      });
      return map;
    },
    [key],
  );
  const map = useQueries({
    queries: accountIds.map((id) => ({
      queryKey: queryKeys.labels(id),
      queryFn: () => mailApi.listLabels(id),
      staleTime: STALE_TIME,
    })),
    combine,
  });
  // A new function only when a label's name, type or color does: counts change with every
  // message read, and rows that take it (for their chips) can then skip re-rendering. It
  // reads the latest labels, counts included.
  const latest = useRef(map);
  // oxlint-disable-next-line react/refs -- the function below reads the latest labels when called.
  latest.current = map;
  const shape = [...map]
    .map(
      ([k, l]) => `${k}\t${l.name}\t${l.type}\t${l.color?.backgroundColor}\t${l.color?.textColor}`,
    )
    .join("\n");
  return useCallback(
    (accountId: string | undefined, labelId: string) =>
      accountId ? latest.current.get(`${accountId}:${labelId}`) : undefined,
    // oxlint-disable-next-line react/memo-dependencies -- `shape` is what decides a new function.
    [shape],
  );
}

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
  return useQuery<MessageSummary[]>({
    ...threadQuery(accountId ?? "", threadId ?? "", alias, options),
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
    queryFn: () => {
      console.log("[hooks:useMessage] fetching message", {
        accountId,
        messageId,
      });
      return mailApi.getMessage(accountId, messageId);
    },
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
  qc: ReturnType<typeof useQueryClient>,
  accountId: string,
  messageId: string,
): Promise<void> {
  const key = queryKeys.message(accountId, messageId);
  const state = qc.getQueryState(key);
  const fresh =
    state !== undefined &&
    state.data !== undefined &&
    !state.isInvalidated &&
    Date.now() - state.dataUpdatedAt < STALE_TIME;
  if (fresh || state?.fetchStatus === "fetching") return;
  const updatedAt = state?.dataUpdatedAt ?? 0;
  try {
    const detail = await mailApi.getMessage(accountId, messageId, { prefetch: true });
    const current = qc.getQueryState(key);
    if (!current || (current.dataUpdatedAt === updatedAt && current.fetchStatus !== "fetching")) {
      qc.setQueryData(key, detail);
    }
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

// The label-count delta math mirrors the backend's local-cache recompute in
// `mail-store.ts`'s `applyLabelChange`/`deleteMessage`, so sidebar/header
// unread badges move in lockstep with the message list instead of only
// updating once the next label sync happens.

type LabelCountDelta = { total: number; unread: number };

function computeLabelCountDeltas(
  priorLabelIds: string[],
  addLabelIds: string[],
  removeLabelIds: string[],
): Map<string, LabelCountDelta> {
  const priorUnread = priorLabelIds.includes("UNREAD");
  const labelSet = new Set(priorLabelIds);
  for (const lid of removeLabelIds) labelSet.delete(lid);
  for (const lid of addLabelIds) labelSet.add(lid);
  const newLabelIds = [...labelSet];
  const newUnread = newLabelIds.includes("UNREAD");

  const deltas = new Map<string, LabelCountDelta>();
  const bump = (labelId: string, total: number, unread: number) => {
    const cur = deltas.get(labelId) ?? { total: 0, unread: 0 };
    deltas.set(labelId, { total: cur.total + total, unread: cur.unread + unread });
  };

  for (const lid of addLabelIds) {
    if (!priorLabelIds.includes(lid)) bump(lid, 1, newUnread ? 1 : 0);
  }
  for (const lid of removeLabelIds) {
    if (priorLabelIds.includes(lid)) bump(lid, -1, priorUnread ? -1 : 0);
  }
  // Toggling UNREAD itself changes the unread count of every *other* label the
  // message already carries (Gmail's per-label unread counters aggregate across
  // all labels on a message), so sweep those separately from the add/remove diff.
  if (priorUnread !== newUnread) {
    const sign = newUnread ? 1 : -1;
    for (const lid of newLabelIds) {
      if (lid === "UNREAD" || addLabelIds.includes(lid) || removeLabelIds.includes(lid)) continue;
      bump(lid, 0, sign);
    }
  }
  return deltas;
}

function applyLabelCountDeltas(
  labels: MailLabel[] | undefined,
  deltas: Map<string, LabelCountDelta>,
): MailLabel[] | undefined {
  if (!labels || deltas.size === 0) return labels;
  return labels.map((l) => {
    const delta = deltas.get(l.id);
    if (!delta) return l;
    return {
      ...l,
      total: Math.max(0, (l.total ?? 0) + delta.total),
      unread: Math.max(0, (l.unread ?? 0) + delta.unread),
    };
  });
}

function messagesFromInfiniteData(
  data: InfiniteData<ListMessagesResult> | undefined,
): MessageSummary[] {
  return data?.pages.flatMap((p) => p.messages) ?? [];
}

function patchMessagesInInfiniteData(
  data: InfiniteData<ListMessagesResult> | undefined,
  match: (m: MessageSummary) => boolean,
  patch: (m: MessageSummary) => MessageSummary,
): InfiniteData<ListMessagesResult> | undefined {
  if (!data) return data;
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      messages: page.messages.map((m) => (match(m) ? patch(m) : m)),
    })),
  };
}

function removeMessagesFromInfiniteData(
  data: InfiniteData<ListMessagesResult> | undefined,
  match: (m: MessageSummary) => boolean,
): InfiniteData<ListMessagesResult> | undefined {
  if (!data) return data;
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      messages: page.messages.filter((m) => !match(m)),
    })),
  };
}

/**
 * Optimistically applies a label change to a row. `scope` says what changed:
 * a whole thread (its label union changes the same way) or one message (an
 * added label joins the thread's union; a removed one may still be on sibling
 * messages, so the union keeps it until the server refresh).
 */
function applyLabelPatch<T extends MessageSummary>(
  m: T,
  addLabelIds: string[],
  removeLabelIds: string[],
  scope: "thread" | "message" = "message",
  archiveFolder?: boolean,
): T {
  const patch = (ids: string[], removals: string[], thread = false) => {
    const landed = landLabelChange(ids, addLabelIds, removals, { archiveFolder, thread });
    const set = new Set(ids);
    for (const lid of landed.remove) set.delete(lid);
    for (const lid of landed.add) set.add(lid);
    return [...set];
  };
  const labelIds = patch(m.labelIds, removeLabelIds, scope === "thread");
  const unread = labelIds.includes("UNREAD");
  const starred = labelIds.includes("STARRED");
  return {
    ...m,
    labelIds,
    unread,
    starred,
    threadUnread: m.threadUnread === undefined ? undefined : unread,
    threadStarred: m.threadStarred === undefined ? undefined : starred,
    threadLabelIds:
      m.threadLabelIds === undefined
        ? undefined
        : scope === "thread"
          ? patch(m.threadLabelIds, removeLabelIds)
          : [...new Set([...m.threadLabelIds, ...labelIds])],
  };
}

/** Where a conversation's mail moved from `from` lands: its undo moves it back from there. */
function landedIn(from: string | undefined, add: string[], remove: string[]): string | undefined {
  if (!from) return undefined;
  const landed = landLabelChange([from], add, remove, { archiveFolder: true });
  return [...landed.add, from].filter((id) => !landed.remove.includes(id)).find(isFolderLabel);
}

function archiveFolderOf(
  qc: ReturnType<typeof useQueryClient>,
  accountId: string,
): boolean | undefined {
  return qc.getQueryData<MailAccount[]>(queryKeys.accounts())?.find((a) => a.id === accountId)
    ?.capabilities?.archiveFolder;
}

/** Signs in to an address (or a new account), asking for `services` when given. */
export function useAddAccount(provider: "gmail" | "outlook" = "gmail") {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input?: string | { email?: string; services?: ResourceKind[] }) => {
      const { email, services } = typeof input === "object" ? input : { email: input };
      console.log("[hooks:useAddAccount] adding account", { provider, email, services });
      return provider === "outlook"
        ? mailApi.addOutlookAccount(email, services)
        : mailApi.addAccount(email, services);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.accounts() });
    },
  });
}

export function useMailProviders() {
  return useQuery({
    queryKey: ["gmail:mailProviders"],
    queryFn: () => mailApi.mailProviders(),
    staleTime: Infinity,
  });
}

export function useAddImapAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (params: AddImapAccountParams) => {
      console.log("[hooks:useAddImapAccount] adding account", { email: params.email });
      return mailApi.addImapAccount(params);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.accounts() });
    },
  });
}

export function useSignInImap() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (params: { accountId: string; password: string }) => {
      console.log("[hooks:useSignInImap] signing in", { accountId: params.accountId });
      return mailApi.signInImap(params.accountId, params.password);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.accounts() });
    },
  });
}

export function useRemoveAccount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (accountId: string) => {
      console.log("[hooks:useRemoveAccount] removing account", { accountId });
      return mailApi.removeAccount(accountId);
    },
    onMutate: async (accountId) => {
      await qc.cancelQueries({ queryKey: queryKeys.accounts() });
      const prev = qc.getQueryData<MailAccount[]>(queryKeys.accounts());
      qc.setQueryData<MailAccount[]>(queryKeys.accounts(), (accounts) =>
        (accounts ?? []).filter((a) => a.id !== accountId),
      );
      return { prev };
    },
    onError: (_err, _vars, context) => {
      if (context?.prev) qc.setQueryData(queryKeys.accounts(), context.prev);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.accounts() });
    },
  });
}

function labelChangeSummary(
  qc: ReturnType<typeof useQueryClient>,
  params: { accountId: string; addLabelIds?: string[]; removeLabelIds?: string[] },
  noun: ActionSummary["noun"],
): ActionSummary | undefined {
  const labels = qc.getQueryData<MailLabel[]>(queryKeys.labels(params.accountId)) ?? [];
  const nameOf = (id: string) => labels.find((l) => l.id === id && l.type === "user")?.name;
  return summarizeLabelChange(
    params.addLabelIds ?? [],
    params.removeLabelIds ?? [],
    noun,
    nameOf,
    archiveFolderOf(qc, params.accountId),
  );
}

export function useModifyMessage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (params: ModifyMessageParams) => {
      console.log("[hooks:useModifyMessage] modifying message", params);
      return mailApi.modifyMessage(params);
    },
    onMutate: async (params) => {
      const { accountId, messageId, addLabelIds = [], removeLabelIds = [] } = params;
      if (!isQuiet(params) && !isPureMarkRead(params.addLabelIds, params.removeLabelIds)) {
        registerUndo(
          {
            kind: "modifyMessage",
            params: {
              accountId,
              messageId,
              addLabelIds: removeLabelIds,
              removeLabelIds: addLabelIds,
            },
          },
          labelChangeSummary(qc, params, "message"),
        );
      }
      const messageKey = queryKeys.message(accountId, messageId);
      const labelsKey = queryKeys.labels(accountId);
      const threadsKey = ["gmail:thread", accountId];

      await Promise.all([
        qc.cancelQueries({ queryKey: messageKey }),
        qc.cancelQueries({ queryKey: ["gmail:messages", accountId] }),
        qc.cancelQueries({ queryKey: ["gmail:combinedMessages"] }),
        qc.cancelQueries({ queryKey: ["gmail:searchMessages"] }),
        qc.cancelQueries({ queryKey: threadsKey }),
        qc.cancelQueries({ queryKey: labelsKey }),
      ]);

      const prevMessage = qc.getQueryData<MessageDetail>(messageKey);
      const prevMessagesQueries = qc.getQueriesData<InfiniteData<ListMessagesResult>>({
        queryKey: ["gmail:messages", accountId],
      });
      const prevCombinedQueries = qc.getQueriesData<InfiniteData<ListMessagesResult>>({
        queryKey: ["gmail:combinedMessages"],
      });
      const prevSearchQueries = qc.getQueriesData<InfiniteData<ListMessagesResult>>({
        queryKey: ["gmail:searchMessages"],
      });
      const prevThreadQueries = qc.getQueriesData<MessageSummary[]>({
        queryKey: threadsKey,
      });
      const prevLabels = qc.getQueryData<MailLabel[]>(labelsKey);

      const priorLabelIds =
        prevMessage?.labelIds ??
        prevMessagesQueries
          .flatMap(([, data]) => messagesFromInfiniteData(data))
          .find((m) => m.id === messageId)?.labelIds ??
        prevCombinedQueries
          .flatMap(([, data]) => messagesFromInfiniteData(data))
          .find((m) => m.id === messageId)?.labelIds ??
        [];

      const archiveFolder = archiveFolderOf(qc, accountId);
      const isTarget = (m: MessageSummary) => m.id === messageId;
      const applyPatch = (m: MessageSummary) =>
        applyLabelPatch(m, addLabelIds, removeLabelIds, "message", archiveFolder);

      if (prevMessage) qc.setQueryData(messageKey, applyPatch(prevMessage));
      qc.setQueriesData(
        { queryKey: ["gmail:messages", accountId] },
        (old: InfiniteData<ListMessagesResult> | undefined) =>
          patchMessagesInInfiniteData(old, isTarget, applyPatch),
      );
      qc.setQueriesData(
        { queryKey: ["gmail:combinedMessages"] },
        (old: InfiniteData<ListMessagesResult> | undefined) =>
          patchMessagesInInfiniteData(old, isTarget, applyPatch),
      );
      qc.setQueriesData(
        { queryKey: ["gmail:searchMessages"] },
        (old: InfiniteData<ListMessagesResult> | undefined) =>
          patchMessagesInInfiniteData(old, isTarget, applyPatch),
      );
      qc.setQueriesData(
        { queryKey: ["gmail-search"] },
        (old: InfiniteData<ListMessagesResult> | undefined) =>
          patchMessagesInInfiniteData(old, isTarget, applyPatch),
      );
      qc.setQueriesData({ queryKey: threadsKey }, (old: MessageSummary[] | undefined) =>
        old?.map((m) => (isTarget(m) ? applyPatch(m) : m)),
      );

      const landed = landLabelChange(priorLabelIds, addLabelIds, removeLabelIds, {
        archiveFolder,
      });
      const deltas = computeLabelCountDeltas(priorLabelIds, landed.add, landed.remove);
      qc.setQueryData<MailLabel[]>(labelsKey, (old) => applyLabelCountDeltas(old, deltas));

      return {
        messageKey,
        labelsKey,
        prevMessage,
        prevMessagesQueries,
        prevCombinedQueries,
        prevSearchQueries,
        prevThreadQueries,
        prevLabels,
      };
    },
    onError: (err, _params, context) => {
      if (isIpcTimeout(err)) {
        console.log("[hooks:useModifyMessage] IPC timed out; backend finishes in background");
        invalidateMailCaches(qc);
        return;
      }
      host().notice({ tone: "error", title: describeWriteError(err) });
      if (!context) return;
      if (context.prevMessage) qc.setQueryData(context.messageKey, context.prevMessage);
      for (const [key, data] of context.prevMessagesQueries) qc.setQueryData(key, data);
      for (const [key, data] of context.prevCombinedQueries) qc.setQueryData(key, data);
      for (const [key, data] of context.prevSearchQueries) qc.setQueryData(key, data);
      for (const [key, data] of context.prevThreadQueries) qc.setQueryData(key, data);
      if (context.prevLabels) qc.setQueryData(context.labelsKey, context.prevLabels);
    },
    onSuccess: (_data, params) => {
      void qc.invalidateQueries({
        queryKey: queryKeys.message(params.accountId, params.messageId),
      });
      void qc.invalidateQueries({
        queryKey: ["gmail:messages", params.accountId],
      });
      // Combined lists aren't keyed by accountId, so the
      // prefix invalidation above never reaches them — without this, read/unread
      // and star changes never show up there until the 30s staleTime lapses.
      void qc.invalidateQueries({ queryKey: ["gmail:combinedMessages"] });
      void qc.invalidateQueries({ queryKey: ["gmail:combinedCounts"] });
      void qc.invalidateQueries({ queryKey: ["gmail:searchMessages"] });
      void qc.invalidateQueries({ queryKey: ["gmail:thread", params.accountId] });
      void qc.invalidateQueries({ queryKey: queryKeys.labels(params.accountId) });
    },
  });
}

export function useTrashMessage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, messageId }: { accountId: string; messageId: string }) => {
      console.log("[hooks:useTrashMessage] trashing message", {
        accountId,
        messageId,
      });
      return mailApi.trashMessage(accountId, messageId);
    },
    onMutate: async (params) => {
      const { accountId, messageId } = params;
      if (!isQuiet(params)) {
        registerUndo(
          { kind: "untrashMessage", params: { accountId, messageId } },
          { verb: "Moved", suffix: " to Trash", noun: "message" },
        );
      }
      const labelsKey = queryKeys.labels(accountId);
      const messageKey = queryKeys.message(accountId, messageId);
      const threadsKey = ["gmail:thread", accountId];
      await Promise.all([
        qc.cancelQueries({ queryKey: ["gmail:messages", accountId] }),
        qc.cancelQueries({ queryKey: ["gmail:combinedMessages"] }),
        qc.cancelQueries({ queryKey: ["gmail:searchMessages"] }),
        qc.cancelQueries({ queryKey: messageKey }),
        qc.cancelQueries({ queryKey: threadsKey }),
        qc.cancelQueries({ queryKey: labelsKey }),
      ]);

      const prevMessagesQueries = qc.getQueriesData<InfiniteData<ListMessagesResult>>({
        queryKey: ["gmail:messages", accountId],
      });
      const prevCombinedQueries = qc.getQueriesData<InfiniteData<ListMessagesResult>>({
        queryKey: ["gmail:combinedMessages"],
      });
      const prevSearchQueries = qc.getQueriesData<InfiniteData<ListMessagesResult>>({
        queryKey: ["gmail:searchMessages"],
      });
      const prevLabels = qc.getQueryData<MailLabel[]>(labelsKey);
      const prevMessage = qc.getQueryData<MessageDetail>(messageKey);
      const prevThreadQueries = qc.getQueriesData<MessageSummary[]>({
        queryKey: threadsKey,
      });

      const priorMessage =
        prevMessagesQueries
          .flatMap(([, data]) => messagesFromInfiniteData(data))
          .find((m) => m.id === messageId) ??
        prevCombinedQueries
          .flatMap(([, data]) => messagesFromInfiniteData(data))
          .find((m) => m.id === messageId);

      const isTarget = (m: MessageSummary) => m.id === messageId;
      const trashPatch = <T extends MessageSummary>(m: T): T =>
        applyLabelPatch(m, ["TRASH"], ["INBOX"]) as T;
      if (prevMessage) qc.setQueryData(messageKey, trashPatch(prevMessage));
      qc.setQueriesData({ queryKey: threadsKey }, (old: MessageSummary[] | undefined) =>
        old?.map((m) => (isTarget(m) ? trashPatch(m) : m)),
      );
      qc.setQueriesData(
        { queryKey: ["gmail:messages", accountId] },
        (old: InfiniteData<ListMessagesResult> | undefined) =>
          removeMessagesFromInfiniteData(old, isTarget),
      );
      qc.setQueriesData(
        { queryKey: ["gmail:combinedMessages"] },
        (old: InfiniteData<ListMessagesResult> | undefined) =>
          removeMessagesFromInfiniteData(old, isTarget),
      );
      qc.setQueriesData(
        { queryKey: ["gmail:searchMessages"] },
        (old: InfiniteData<ListMessagesResult> | undefined) =>
          removeMessagesFromInfiniteData(old, isTarget),
      );
      qc.setQueriesData(
        { queryKey: ["gmail-search"] },
        (old: InfiniteData<ListMessagesResult> | undefined) =>
          patchMessagesInInfiniteData(old, isTarget, trashPatch),
      );

      if (priorMessage) {
        const deltas = new Map<string, LabelCountDelta>(
          priorMessage.labelIds.map((lid) => [
            lid,
            { total: -1, unread: priorMessage.unread ? -1 : 0 },
          ]),
        );
        qc.setQueryData<MailLabel[]>(labelsKey, (old) => applyLabelCountDeltas(old, deltas));
      }

      return {
        messageKey,
        labelsKey,
        prevMessage,
        prevThreadQueries,
        prevMessagesQueries,
        prevCombinedQueries,
        prevSearchQueries,
        prevLabels,
      };
    },
    onError: (err, _vars, context) => {
      if (isIpcTimeout(err)) {
        invalidateMailCaches(qc);
        return;
      }
      host().notice({ tone: "error", title: describeWriteError(err) });
      if (!context) return;
      if (context.prevMessage) qc.setQueryData(context.messageKey, context.prevMessage);
      for (const [key, data] of context.prevThreadQueries) qc.setQueryData(key, data);
      for (const [key, data] of context.prevMessagesQueries) qc.setQueryData(key, data);
      for (const [key, data] of context.prevCombinedQueries) qc.setQueryData(key, data);
      for (const [key, data] of context.prevSearchQueries) qc.setQueryData(key, data);
      if (context.prevLabels) qc.setQueryData(context.labelsKey, context.prevLabels);
    },
    onSuccess: (_data, { accountId }) => {
      void qc.invalidateQueries({ queryKey: ["gmail:messages", accountId] });
      void qc.invalidateQueries({ queryKey: ["gmail:combinedMessages"] });
      void qc.invalidateQueries({ queryKey: ["gmail:combinedCounts"] });
      void qc.invalidateQueries({ queryKey: ["gmail:searchMessages"] });
      void qc.invalidateQueries({ queryKey: ["gmail:message", accountId] });
      void qc.invalidateQueries({ queryKey: ["gmail:thread", accountId] });
      void qc.invalidateQueries({ queryKey: queryKeys.labels(accountId) });
    },
  });
}

export function useModifyThread() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (params: ModifyThreadParams) => {
      console.log("[hooks:useModifyThread] modifying thread", params);
      return mailApi.modifyThread(params);
    },
    onMutate: async (params) => {
      const { accountId, threadId, addLabelIds = [], removeLabelIds = [], from } = params;
      if (!isQuiet(params) && !isPureMarkRead(params.addLabelIds, params.removeLabelIds)) {
        registerUndo(
          {
            kind: "modifyThread",
            params: {
              accountId,
              threadId,
              addLabelIds: removeLabelIds,
              removeLabelIds: addLabelIds,
              from: landedIn(from, addLabelIds, removeLabelIds),
            },
          },
          labelChangeSummary(qc, params, "conversation"),
        );
      }
      const threadKey = queryKeys.thread(accountId, threadId);
      const labelsKey = queryKeys.labels(accountId);
      const messagesKey = ["gmail:message", accountId];
      const inThread = (m: MessageSummary) =>
        (m.threadId || m.id) === threadId && (m.accountId ?? accountId) === accountId;

      await Promise.all([
        qc.cancelQueries({ queryKey: ["gmail:messages", accountId] }),
        qc.cancelQueries({ queryKey: ["gmail:combinedMessages"] }),
        qc.cancelQueries({ queryKey: ["gmail:searchMessages"] }),
        qc.cancelQueries({ queryKey: ["gmail-search"] }),
        qc.cancelQueries({ queryKey: messagesKey }),
        qc.cancelQueries({ queryKey: threadKey }),
        qc.cancelQueries({ queryKey: labelsKey }),
      ]);

      const prevMessagesQueries = qc.getQueriesData<InfiniteData<ListMessagesResult>>({
        queryKey: ["gmail:messages", accountId],
      });
      const prevCombinedQueries = qc.getQueriesData<InfiniteData<ListMessagesResult>>({
        queryKey: ["gmail:combinedMessages"],
      });
      const prevSearchQueries = qc.getQueriesData<InfiniteData<ListMessagesResult>>({
        queryKey: ["gmail:searchMessages"],
      });
      const prevMailSearchQueries = qc.getQueriesData<InfiniteData<ListMessagesResult>>({
        queryKey: ["gmail-search"],
      });
      const prevMessageQueries = qc
        .getQueriesData<MessageDetail>({ queryKey: messagesKey })
        .filter(([, message]) => message && inThread(message));
      const prevThread = qc.getQueryData<MessageSummary[]>(threadKey);
      const prevLabels = qc.getQueryData<MailLabel[]>(labelsKey);

      const archiveFolder = archiveFolderOf(qc, accountId);
      const applyPatch = (m: MessageSummary) =>
        applyLabelPatch(m, addLabelIds, removeLabelIds, "thread", archiveFolder);
      const takes = (m: MessageSummary) =>
        !archiveFolder || inThreadChange(m.labelIds, addLabelIds, removeLabelIds, from);

      for (const [key, message] of prevMessageQueries) {
        if (message && takes(message)) qc.setQueryData(key, applyPatch(message));
      }

      qc.setQueriesData(
        { queryKey: ["gmail:messages", accountId] },
        (old: InfiniteData<ListMessagesResult> | undefined) =>
          patchMessagesInInfiniteData(old, inThread, applyPatch),
      );
      qc.setQueriesData(
        { queryKey: ["gmail:combinedMessages"] },
        (old: InfiniteData<ListMessagesResult> | undefined) =>
          patchMessagesInInfiniteData(old, inThread, applyPatch),
      );
      qc.setQueriesData(
        { queryKey: ["gmail:searchMessages"] },
        (old: InfiniteData<ListMessagesResult> | undefined) =>
          patchMessagesInInfiniteData(old, inThread, applyPatch),
      );
      qc.setQueriesData(
        { queryKey: ["gmail-search"] },
        (old: InfiniteData<ListMessagesResult> | undefined) =>
          patchMessagesInInfiniteData(old, inThread, applyPatch),
      );
      qc.setQueriesData<MessageSummary[]>({ queryKey: threadKey }, (old) =>
        old?.map((m) => (takes(m) ? applyPatch(m) : m)),
      );

      // Thread-scoped removals also drop the row from lists the thread can no
      // longer match, so archive/move/junk clear the view instantly like trash.
      // Safe only here (whole-thread removal); single-message ops can't know
      // whether sibling messages still match.
      // All Mail (per account, or a custom mailbox's rules without labels) only loses
      // threads that become spam/trash. Mail put in a folder leaves the Archive.
      const leavesAllMail = addLabelIds.includes("SPAM") || addLabelIds.includes("TRASH");
      const leaves = landLabelChange([], addLabelIds, removeLabelIds, { archiveFolder }).remove;
      if (leaves.length > 0 || leavesAllMail) {
        for (const [key] of prevMessagesQueries) {
          const listLabelId = key[2];
          if (
            typeof listLabelId === "string" &&
            (leaves.includes(listLabelId) || (leavesAllMail && listLabelId === ALL_MAIL_LABEL_ID))
          ) {
            qc.setQueryData(key, (old: InfiniteData<ListMessagesResult> | undefined) =>
              removeMessagesFromInfiniteData(old, inThread),
            );
          }
        }
        for (const [key] of prevCombinedQueries) {
          const rules = key[1] as CombinedRule[] | undefined;
          if (
            Array.isArray(rules) &&
            rules.length > 0 &&
            rules.every(
              (r) =>
                r.allOf.some((id) => leaves.includes(id)) ||
                (leavesAllMail && r.allOf.length === 0),
            )
          ) {
            qc.setQueryData(key, (old: InfiniteData<ListMessagesResult> | undefined) =>
              removeMessagesFromInfiniteData(old, inThread),
            );
          }
        }
      }

      // Per-message count deltas summed across the thread; only possible when
      // the thread's messages are cached (reader open) — invalidation reconciles.
      if (prevThread) {
        const merged = new Map<string, LabelCountDelta>();
        for (const msg of prevThread) {
          if (!takes(msg)) continue;
          const landed = landLabelChange(msg.labelIds, addLabelIds, removeLabelIds, {
            archiveFolder,
            thread: !from,
          });
          for (const [lid, d] of computeLabelCountDeltas(msg.labelIds, landed.add, landed.remove)) {
            const cur = merged.get(lid) ?? { total: 0, unread: 0 };
            merged.set(lid, { total: cur.total + d.total, unread: cur.unread + d.unread });
          }
        }
        qc.setQueryData<MailLabel[]>(labelsKey, (old) => applyLabelCountDeltas(old, merged));
      }

      return {
        threadKey,
        labelsKey,
        prevMessagesQueries,
        prevCombinedQueries,
        prevSearchQueries,
        prevMailSearchQueries,
        prevMessageQueries,
        prevThread,
        prevLabels,
      };
    },
    onError: (err, _params, context) => {
      if (isIpcTimeout(err)) {
        console.log("[hooks:useModifyThread] IPC timed out; backend finishes in background");
        invalidateMailCaches(qc);
        return;
      }
      host().notice({ tone: "error", title: describeWriteError(err) });
      if (!context) return;
      for (const [key, data] of context.prevMessagesQueries) qc.setQueryData(key, data);
      for (const [key, data] of context.prevCombinedQueries) qc.setQueryData(key, data);
      for (const [key, data] of context.prevSearchQueries) qc.setQueryData(key, data);
      for (const [key, data] of context.prevMailSearchQueries) qc.setQueryData(key, data);
      for (const [key, data] of context.prevMessageQueries) qc.setQueryData(key, data);
      if (context.prevThread) qc.setQueryData(context.threadKey, context.prevThread);
      // The alias mailboxes' copies were patched by prefix too.
      void qc.invalidateQueries({ queryKey: context.threadKey });
      if (context.prevLabels) qc.setQueryData(context.labelsKey, context.prevLabels);
    },
    onSuccess: (_data, params) => {
      const changed = [...(params.addLabelIds ?? []), ...(params.removeLabelIds ?? [])];
      const flagsOnly =
        changed.length > 0 && changed.every((id) => id === "UNREAD" || id === "STARRED");
      void qc.invalidateQueries({ queryKey: queryKeys.labels(params.accountId) });
      void qc.invalidateQueries({ queryKey: ["gmail:combinedCounts"] });
      // For pure read/star toggles the optimistic patch already updated every cached list/thread
      // page; invalidating ["gmail:messages"] would refetch all loaded pages (hundreds of rows).
      if (flagsOnly) return;
      void qc.invalidateQueries({ queryKey: ["gmail:messages", params.accountId] });
      void qc.invalidateQueries({ queryKey: ["gmail:combinedMessages"] });
      void qc.invalidateQueries({ queryKey: ["gmail:searchMessages"] });
      void qc.invalidateQueries({ queryKey: ["gmail:thread", params.accountId] });
      void qc.invalidateQueries({ queryKey: ["gmail:message", params.accountId] });
    },
  });
}

export function useTrashThread() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      accountId,
      threadId,
      from,
    }: {
      accountId: string;
      threadId: string;
      /** The folder the list it was deleted from shows (`actedFrom`). */
      from?: string;
    }) => {
      console.log("[hooks:useTrashThread] trashing thread", { accountId, threadId, from });
      return mailApi.trashThread(accountId, threadId, from);
    },
    onMutate: async (params) => {
      const { accountId, threadId } = params;
      if (!isQuiet(params)) {
        registerUndo(
          { kind: "untrashThread", params: { accountId, threadId } },
          { verb: "Moved", suffix: " to Trash", noun: "conversation" },
        );
      }
      const threadKey = queryKeys.thread(accountId, threadId);
      const labelsKey = queryKeys.labels(accountId);

      await Promise.all([
        qc.cancelQueries({ queryKey: ["gmail:messages", accountId] }),
        qc.cancelQueries({ queryKey: ["gmail:combinedMessages"] }),
        qc.cancelQueries({ queryKey: ["gmail:searchMessages"] }),
        qc.cancelQueries({ queryKey: threadKey }),
        qc.cancelQueries({ queryKey: labelsKey }),
      ]);

      const prevMessagesQueries = qc.getQueriesData<InfiniteData<ListMessagesResult>>({
        queryKey: ["gmail:messages", accountId],
      });
      const prevCombinedQueries = qc.getQueriesData<InfiniteData<ListMessagesResult>>({
        queryKey: ["gmail:combinedMessages"],
      });
      const prevSearchQueries = qc.getQueriesData<InfiniteData<ListMessagesResult>>({
        queryKey: ["gmail:searchMessages"],
      });
      const prevThread = qc.getQueryData<MessageSummary[]>(threadKey);
      const prevLabels = qc.getQueryData<MailLabel[]>(labelsKey);

      const inThread = (m: MessageSummary) =>
        (m.threadId || m.id) === threadId && (m.accountId ?? accountId) === accountId;
      const prevDetailQueries = qc.getQueriesData<MessageDetail>({
        queryKey: ["gmail:message", accountId],
      });
      const archiveFolder = archiveFolderOf(qc, accountId);
      const threadTrashPatch = <T extends MessageSummary>(m: T): T =>
        !archiveFolder || inThreadChange(m.labelIds, ["TRASH"], [], params.from)
          ? (applyLabelPatch(m, ["TRASH"], ["INBOX"], "thread") as T)
          : m;
      qc.setQueryData(threadKey, (old: MessageSummary[] | undefined) => old?.map(threadTrashPatch));
      for (const [key, detail] of prevDetailQueries) {
        if (detail && (detail.threadId || detail.id) === threadId) {
          qc.setQueryData(key, threadTrashPatch(detail));
        }
      }

      qc.setQueriesData(
        { queryKey: ["gmail:messages", accountId] },
        (old: InfiniteData<ListMessagesResult> | undefined) =>
          removeMessagesFromInfiniteData(old, inThread),
      );
      qc.setQueriesData(
        { queryKey: ["gmail:combinedMessages"] },
        (old: InfiniteData<ListMessagesResult> | undefined) =>
          removeMessagesFromInfiniteData(old, inThread),
      );
      qc.setQueriesData(
        { queryKey: ["gmail:searchMessages"] },
        (old: InfiniteData<ListMessagesResult> | undefined) =>
          removeMessagesFromInfiniteData(old, inThread),
      );
      qc.setQueriesData(
        { queryKey: ["gmail-search"] },
        (old: InfiniteData<ListMessagesResult> | undefined) =>
          patchMessagesInInfiniteData(old, inThread, threadTrashPatch),
      );

      if (prevThread) {
        const merged = new Map<string, LabelCountDelta>();
        for (const msg of prevThread) {
          for (const lid of msg.labelIds) {
            const cur = merged.get(lid) ?? { total: 0, unread: 0 };
            merged.set(lid, { total: cur.total - 1, unread: cur.unread - (msg.unread ? 1 : 0) });
          }
        }
        qc.setQueryData<MailLabel[]>(labelsKey, (old) => applyLabelCountDeltas(old, merged));
      }

      return {
        threadKey,
        labelsKey,
        prevMessagesQueries,
        prevCombinedQueries,
        prevSearchQueries,
        prevThread,
        prevLabels,
        prevDetailQueries,
      };
    },
    onError: (err, _vars, context) => {
      if (isIpcTimeout(err)) {
        invalidateMailCaches(qc);
        return;
      }
      host().notice({ tone: "error", title: describeWriteError(err) });
      if (!context) return;
      for (const [key, data] of context.prevMessagesQueries) qc.setQueryData(key, data);
      for (const [key, data] of context.prevCombinedQueries) qc.setQueryData(key, data);
      for (const [key, data] of context.prevSearchQueries) qc.setQueryData(key, data);
      for (const [key, data] of context.prevDetailQueries) qc.setQueryData(key, data);
      if (context.prevThread) qc.setQueryData(context.threadKey, context.prevThread);
      if (context.prevLabels) qc.setQueryData(context.labelsKey, context.prevLabels);
    },
    onSuccess: (_data, { accountId }) => {
      void qc.invalidateQueries({ queryKey: ["gmail:messages", accountId] });
      void qc.invalidateQueries({ queryKey: ["gmail:combinedMessages"] });
      void qc.invalidateQueries({ queryKey: ["gmail:combinedCounts"] });
      void qc.invalidateQueries({ queryKey: ["gmail:searchMessages"] });
      void qc.invalidateQueries({ queryKey: ["gmail:thread", accountId] });
      void qc.invalidateQueries({ queryKey: queryKeys.labels(accountId) });
    },
  });
}

export function useSendMessage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (params: SendMessageParams) => {
      console.log("[hooks:useSendMessage] sending message", {
        to: params.to,
        subject: params.subject,
      });
      return mailApi.sendMessage(params);
    },
    onSuccess: (_data, params) => {
      void qc.invalidateQueries({
        queryKey: ["gmail:messages", params.accountId],
      });
      void qc.invalidateQueries({ queryKey: ["gmail:thread", params.accountId] });
      void qc.invalidateQueries({ queryKey: ["gmail:combinedMessages"] });
      void qc.invalidateQueries({ queryKey: ["gmail:combinedCounts"] });
      void qc.invalidateQueries({ queryKey: ["gmail:searchMessages"] });
      void qc.invalidateQueries({ queryKey: queryKeys.labels(params.accountId) });
    },
  });
}

export function useSuggestContacts(q: string, enabled = true) {
  return useQuery<ContactSuggestion[]>({
    queryKey: ["gmail:suggestContacts", q],
    queryFn: () => mailApi.suggestContacts({ q }),
    enabled: enabled && q.trim().length > 0,
    staleTime: STALE_TIME,
    placeholderData: (prev) => prev,
  });
}

export function syncStatusPollMs(status: SyncStatus | undefined): number {
  if (status?.syncing) return 1500;
  return status?.download ? 4000 : 10_000;
}

/**
 * The account's sync status as `useAccountSync` polls it, without starting a sync: `select` picks
 * what the caller shows, so it renders again when that changes, not at every poll.
 */
export function useSyncStatus<T = SyncStatus>(
  accountId: string | null,
  select?: (status: SyncStatus) => T,
): T | null {
  return (
    useQuery<SyncStatus, Error, T>({
      queryKey: ["gmail:syncStatus", accountId],
      queryFn: () => mailApi.getSyncStatus(accountId!),
      enabled: accountId != null,
      refetchInterval: (query) => syncStatusPollMs(query.state.data),
      select,
    }).data ?? null
  );
}

export function useAccountSync(accountId: string | null): SyncStatus | null {
  const qc = useQueryClient();

  const statusQuery = useQuery<SyncStatus>({
    queryKey: ["gmail:syncStatus", accountId],
    queryFn: () => mailApi.getSyncStatus(accountId!),
    enabled: accountId != null,
    // Idle poll (vs false) so timer-driven backend syncs are still noticed.
    refetchInterval: (query) => syncStatusPollMs(query.state.data),
  });

  useEffect(() => {
    if (!accountId) return;
    console.log("[hooks:useAccountSync] starting sync", { accountId });
    void mailApi.syncAccount(accountId).then(() => {
      void qc.invalidateQueries({ queryKey: ["gmail:syncStatus", accountId] });
    });
  }, [accountId, qc]);

  useEffect(() => {
    if (!accountId) return;
    return listen("gmail:sync-started", () => {
      void qc.invalidateQueries({ queryKey: ["gmail:syncStatus", accountId] });
    });
  }, [accountId, qc]);

  // Refresh combined lists when sync changed what they show (revision moves), never
  // just because a routine check for new mail ran.
  useEffect(() => {
    const status = statusQuery.data;
    if (!status || !accountId) return;
    if (shouldRefreshLists(accountId, status)) {
      void qc.invalidateQueries({ queryKey: ["gmail:messages", accountId] });
      void qc.invalidateQueries({ queryKey: ["gmail:searchMessages"] });
      void qc.invalidateQueries({ queryKey: queryKeys.labels(accountId) });
      void qc.invalidateQueries({ queryKey: ["gmail:combinedCounts"] });
      void qc.invalidateQueries({ queryKey: ["gmail:thread", accountId] });
    }
  }, [statusQuery.data, accountId, qc]);

  return statusQuery.data ?? null;
}

/**
 * Whether sync changed the cache since lists last refreshed (its revision
 * moved). Every refetch of an infinite list reloads ALL its loaded pages, so
 * while a long full sync of a big mailbox keeps writing, lists refresh at
 * most every LIST_REFRESH_MS; once sync is idle a change refreshes at once.
 * Offline body downloads don't change list rows and don't move the revision.
 */
const LIST_REFRESH_MS = 8000;
const lastListRefresh = new Map<string, number>();
const refreshedRevision = new Map<string, number>();
function shouldRefreshLists(key: string, status: SyncStatus): boolean {
  const seen = refreshedRevision.get(key);
  if (seen === undefined) {
    refreshedRevision.set(key, status.revision);
    return false;
  }
  if (status.revision === seen) return false;
  const now = Date.now();
  if (status.syncing && now - (lastListRefresh.get(key) ?? 0) < LIST_REFRESH_MS) return false;
  refreshedRevision.set(key, status.revision);
  lastListRefresh.set(key, now);
  return true;
}

export function syncLabel(status: SyncStatus): string {
  if (status.syncing && status.phase === "full" && status.total) {
    return `Syncing ${status.synced.toLocaleString()} of ~${status.total.toLocaleString()}`;
  }
  if (status.syncing && status.phase === "full") return "Syncing…";
  if (status.download) {
    return `Downloading messages ${status.download.done.toLocaleString()} of ${status.download.total.toLocaleString()}`;
  }
  if (status.phase === "incremental") return "Checking for new mail…";
  return "Syncing…";
}

export function useGlobalSyncStatus(accountIds: string[]): { syncing: boolean; label: string } {
  const qc = useQueryClient();
  // The backend broadcasts when any sync starts so idle 10s polls don't miss
  // short syncs (menu-triggered "Synchronize All Mailboxes", the auto timer).
  useEffect(() => {
    const unsubscribe = listen("gmail:sync-started", () => {
      void qc.invalidateQueries({ queryKey: ["gmail:syncStatus"] });
    });
    return unsubscribe;
  }, [qc]);

  const results = useQueries({
    queries: accountIds.map((id) => ({
      queryKey: ["gmail:syncStatus", id],
      queryFn: () => mailApi.getSyncStatus(id),
      refetchInterval: (query: { state: { data?: SyncStatus } }) =>
        syncStatusPollMs(query.state.data),
    })),
  });
  const active = results
    .map((r) => r.data as SyncStatus | undefined)
    .filter(
      (s): s is SyncStatus => (s?.syncing === true && s.phase === "full") || s?.download != null,
    );
  if (active.length === 0) return { syncing: false, label: "" };
  return {
    syncing: true,
    label: active.length === 1 ? syncLabel(active[0]) : `Syncing ${active.length} accounts…`,
  };
}

/**
 * Same as `useAccountSync` but for every account at once — a custom mailbox has no
 * single "active account" to drive `useAccountSync`, so its per-account
 * label counts (used by the mailbox header) would otherwise never refresh once
 * the background sync fills them in.
 */
export function useSyncAccountLabels(accountIds: string[], enabled: boolean): void {
  const qc = useQueryClient();

  const results = useQueries({
    queries: accountIds.map((id) => ({
      queryKey: ["gmail:syncStatus", id],
      queryFn: () => mailApi.getSyncStatus(id),
      enabled,
      refetchInterval: (query: { state: { data?: SyncStatus } }) =>
        syncStatusPollMs(query.state.data),
    })),
  });

  const accountIdsKey = accountIds.join(",");
  useEffect(() => {
    if (!enabled) return;
    for (const id of accountIdsKey ? accountIdsKey.split(",") : []) {
      void mailApi.syncAccount(id);
    }
  }, [enabled, accountIdsKey]);

  useEffect(() => {
    if (!enabled) return;
    return listen("gmail:sync-started", () => {
      void qc.invalidateQueries({ queryKey: ["gmail:syncStatus"] });
    });
  }, [enabled, qc]);

  const progressKey = results
    .map((r) => {
      const s = r.data as SyncStatus | undefined;
      return s ? `${s.revision}:${s.syncing}` : "";
    })
    .join(",");
  useEffect(() => {
    if (!enabled) return;
    let anyProgressed = false;
    results.forEach((r, i) => {
      // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Serialized account and progress keys track meaningful query changes; result-array identities are unstable.
      const accountId = accountIds[i];
      const status = r.data as SyncStatus | undefined;
      if (!status) return;
      if (shouldRefreshLists(`combined:${accountId}`, status)) {
        anyProgressed = true;
        void qc.invalidateQueries({ queryKey: queryKeys.labels(accountId) });
        void qc.invalidateQueries({ queryKey: ["gmail:thread", accountId] });
      }
    });
    if (anyProgressed) {
      void qc.invalidateQueries({ queryKey: ["gmail:combinedMessages"] });
      void qc.invalidateQueries({ queryKey: ["gmail:combinedCounts"] });
      void qc.invalidateQueries({ queryKey: ["gmail:searchMessages"] });
    }
  }, [progressKey, enabled, accountIdsKey, qc]);
}

function useUntrashInvalidation() {
  const qc = useQueryClient();
  return (accountId: string) => {
    void qc.invalidateQueries({ queryKey: ["gmail:messages", accountId] });
    void qc.invalidateQueries({ queryKey: ["gmail:message", accountId] });
    void qc.invalidateQueries({ queryKey: ["gmail:combinedMessages"] });
    void qc.invalidateQueries({ queryKey: ["gmail:combinedCounts"] });
    void qc.invalidateQueries({ queryKey: ["gmail:searchMessages"] });
    void qc.invalidateQueries({ queryKey: ["gmail:thread", accountId] });
    void qc.invalidateQueries({ queryKey: queryKeys.labels(accountId) });
  };
}

function useUntrashOptimism() {
  const qc = useQueryClient();
  return async (accountId: string, match: (m: MessageSummary) => boolean) => {
    const threadsKey = ["gmail:thread", accountId];
    const detailKey = ["gmail:message", accountId];
    await Promise.all([
      qc.cancelQueries({ queryKey: threadsKey }),
      qc.cancelQueries({ queryKey: detailKey }),
    ]);
    const prevThreadQueries = qc.getQueriesData<MessageSummary[]>({ queryKey: threadsKey });
    const prevDetailQueries = qc.getQueriesData<MessageDetail>({ queryKey: detailKey });
    const patch = <T extends MessageSummary>(m: T): T => applyLabelPatch(m, [], ["TRASH"]) as T;
    qc.setQueriesData({ queryKey: threadsKey }, (old: MessageSummary[] | undefined) =>
      old?.map((m) => (match(m) ? patch(m) : m)),
    );
    for (const [key, detail] of prevDetailQueries) {
      if (detail && match(detail)) qc.setQueryData(key, patch(detail));
    }
    return { prevThreadQueries, prevDetailQueries };
  };
}

type UntrashContext = Awaited<ReturnType<ReturnType<typeof useUntrashOptimism>>>;

function rollbackUntrash(
  qc: ReturnType<typeof useQueryClient>,
  err: unknown,
  context?: UntrashContext,
) {
  if (isIpcTimeout(err)) {
    invalidateMailCaches(qc);
    return;
  }
  host().notice({ tone: "error", title: describeWriteError(err) });
  if (!context) return;
  for (const [key, data] of context.prevThreadQueries) qc.setQueryData(key, data);
  for (const [key, data] of context.prevDetailQueries) qc.setQueryData(key, data);
}

export function useDeleteThreadsForever() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, threadIds }: { accountId: string; threadIds: string[] }) => {
      console.log("[hooks:useDeleteThreadsForever]", { accountId, count: threadIds.length });
      return mailApi.deleteThreadsForever(accountId, threadIds);
    },
    onMutate: async ({ accountId, threadIds }) => {
      const idSet = new Set(threadIds);
      const labelsKey = queryKeys.labels(accountId);
      await Promise.all([
        qc.cancelQueries({ queryKey: ["gmail:messages", accountId] }),
        qc.cancelQueries({ queryKey: ["gmail:combinedMessages"] }),
        qc.cancelQueries({ queryKey: ["gmail:searchMessages"] }),
        qc.cancelQueries({ queryKey: ["gmail:thread", accountId] }),
        qc.cancelQueries({ queryKey: labelsKey }),
      ]);
      const prevMessagesQueries = qc.getQueriesData<InfiniteData<ListMessagesResult>>({
        queryKey: ["gmail:messages", accountId],
      });
      const prevCombinedQueries = qc.getQueriesData<InfiniteData<ListMessagesResult>>({
        queryKey: ["gmail:combinedMessages"],
      });
      const prevSearchQueries = qc.getQueriesData<InfiniteData<ListMessagesResult>>({
        queryKey: ["gmail:searchMessages"],
      });
      const prevThreads = threadIds.map(
        (threadId) =>
          [
            queryKeys.thread(accountId, threadId),
            qc.getQueryData<MessageSummary[]>(queryKeys.thread(accountId, threadId)),
          ] as const,
      );
      const prevLabels = qc.getQueryData<MailLabel[]>(labelsKey);

      const inThreads = (m: MessageSummary) =>
        idSet.has(m.threadId || m.id) && (m.accountId ?? accountId) === accountId;
      qc.setQueriesData(
        { queryKey: ["gmail:messages", accountId] },
        (old: InfiniteData<ListMessagesResult> | undefined) =>
          removeMessagesFromInfiniteData(old, inThreads),
      );
      qc.setQueriesData(
        { queryKey: ["gmail:combinedMessages"] },
        (old: InfiniteData<ListMessagesResult> | undefined) =>
          removeMessagesFromInfiniteData(old, inThreads),
      );
      qc.setQueriesData(
        { queryKey: ["gmail:searchMessages"] },
        (old: InfiniteData<ListMessagesResult> | undefined) =>
          removeMessagesFromInfiniteData(old, inThreads),
      );
      qc.setQueriesData(
        { queryKey: ["gmail-search"] },
        (old: InfiniteData<ListMessagesResult> | undefined) =>
          removeMessagesFromInfiniteData(old, inThreads),
      );

      const merged = new Map<string, LabelCountDelta>();
      for (const [key, rows] of prevThreads) {
        for (const msg of rows ?? []) {
          for (const lid of msg.labelIds) {
            const cur = merged.get(lid) ?? { total: 0, unread: 0 };
            merged.set(lid, { total: cur.total - 1, unread: cur.unread - (msg.unread ? 1 : 0) });
          }
        }
        qc.setQueryData(key, []);
      }
      if (merged.size > 0) {
        qc.setQueryData<MailLabel[]>(labelsKey, (old) => applyLabelCountDeltas(old, merged));
      }

      return {
        labelsKey,
        prevMessagesQueries,
        prevCombinedQueries,
        prevSearchQueries,
        prevThreads,
        prevLabels,
      };
    },
    onError: (err, _vars, context) => {
      if (isIpcTimeout(err)) {
        invalidateMailCaches(qc);
        return;
      }
      host().notice({ tone: "error", title: describeWriteError(err) });
      if (!context) return;
      for (const [key, data] of context.prevMessagesQueries) qc.setQueryData(key, data);
      for (const [key, data] of context.prevCombinedQueries) qc.setQueryData(key, data);
      for (const [key, data] of context.prevSearchQueries) qc.setQueryData(key, data);
      for (const [key, data] of context.prevThreads) qc.setQueryData(key, data);
      if (context.prevLabels) qc.setQueryData(context.labelsKey, context.prevLabels);
    },
    onSuccess: (_data, { accountId }) => {
      void qc.invalidateQueries({ queryKey: ["gmail:messages", accountId] });
      void qc.invalidateQueries({ queryKey: ["gmail:combinedMessages"] });
      void qc.invalidateQueries({ queryKey: ["gmail:combinedCounts"] });
      void qc.invalidateQueries({ queryKey: ["gmail:searchMessages"] });
      void qc.invalidateQueries({ queryKey: ["gmail:message", accountId] });
      void qc.invalidateQueries({ queryKey: ["gmail:thread", accountId] });
      void qc.invalidateQueries({ queryKey: queryKeys.labels(accountId) });
    },
  });
}

/** Delete in Drafts: the conversation's drafts go, and the mail they answer stays. */
export function useDiscardThreadDrafts() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, threadId }: { accountId: string; threadId: string }) => {
      console.log("[hooks:useDiscardThreadDrafts]", { accountId, threadId });
      return mailApi.discardThreadDrafts(accountId, threadId);
    },
    onMutate: ({ accountId, threadId }) => {
      const inThread = (m: MessageSummary) =>
        (m.threadId || m.id) === threadId && (m.accountId ?? accountId) === accountId;
      qc.setQueriesData(
        { queryKey: queryKeys.messages(accountId, "DRAFT") },
        (old: InfiniteData<ListMessagesResult> | undefined) =>
          removeMessagesFromInfiniteData(old, inThread),
      );
    },
    onError: (err) => host().notice({ tone: "error", title: describeWriteError(err) }),
    onSettled: () => invalidateMailCaches(qc),
  });
}

export function useMarkLabelRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ accountId, labelId }: { accountId: string; labelId: string }) => {
      console.log("[hooks:useMarkLabelRead]", { accountId, labelId });
      return (await mailApi.markLabelRead(accountId, labelId)).count;
    },
    onSuccess: (count) => {
      if (count === 0) host().notice({ tone: "success", title: "Everything here is already read" });
    },
    onSettled: () => invalidateMailCaches(qc),
    onError: (err) =>
      host().notice({ tone: "error", title: `Couldn't mark it read: ${describeWriteError(err)}` }),
  });
}

export function useEmptyFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      accountId,
      labelId,
    }: {
      accountId: string;
      labelId: "SPAM" | "TRASH";
    }) => {
      console.log("[hooks:useEmptyFolder]", { accountId, labelId });
      return (await mailApi.emptyFolder(accountId, labelId)).deleted;
    },
    onSuccess: (deleted, { labelId }) => {
      clearUndo();
      invalidateMailCaches(qc);
      const where = labelId === "SPAM" ? "Junk" : "Trash";
      host().notice({
        tone: "success",
        title:
          deleted === 0
            ? `${where} was already empty`
            : `Deleted ${deleted.toLocaleString()} message${deleted === 1 ? "" : "s"} from ${where}`,
      });
    },
    onError: (err) =>
      host().notice({ tone: "error", title: `Couldn't empty it: ${describeWriteError(err)}` }),
  });
}

export function useUntrashThread() {
  const qc = useQueryClient();
  const invalidate = useUntrashInvalidation();
  const optimism = useUntrashOptimism();
  return useMutation({
    mutationFn: (params: { accountId: string; threadId: string }) => {
      console.log("[hooks:useUntrashThread]", params);
      return mailApi.untrashThread(params.accountId, params.threadId);
    },
    onMutate: ({ accountId, threadId }) =>
      optimism(accountId, (m) => (m.threadId || m.id) === threadId),
    onError: (err, _vars, context) => rollbackUntrash(qc, err, context),
    onSuccess: (_data, { accountId }) => invalidate(accountId),
  });
}

export function useUntrashMessage() {
  const qc = useQueryClient();
  const invalidate = useUntrashInvalidation();
  const optimism = useUntrashOptimism();
  return useMutation({
    mutationFn: (params: { accountId: string; messageId: string }) => {
      console.log("[hooks:useUntrashMessage]", params);
      return mailApi.untrashMessage(params.accountId, params.messageId);
    },
    onMutate: ({ accountId, messageId }) => optimism(accountId, (m) => m.id === messageId),
    onError: (err, _vars, context) => rollbackUntrash(qc, err, context),
    onSuccess: (_data, { accountId }) => invalidate(accountId),
  });
}

export function useGetAttachment() {
  return useMutation({
    mutationFn: (params: {
      accountId: string;
      messageId: string;
      attachmentId: string;
      filename: string;
      mimeType: string;
    }) => {
      console.log("[hooks:useGetAttachment] downloading attachment", {
        filename: params.filename,
      });
      return mailApi.getAttachment(params);
    },
  });
}
