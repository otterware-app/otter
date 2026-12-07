import { listen } from "@otter/client/bridge";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { useEffect } from "react";

import {
  accountingApi,
  type EntryFilter,
  type EntryList,
  type EntryQuery,
  type Kept,
} from "./api.ts";

export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const KEY = "otter-accounting";
const PAGE = 100;

let following: QueryClient | null = null;

/** Accounting is the Otter account's: signing out of it, or into another, starts it over. */
export function useAccountingStatus() {
  const qc = useQueryClient();
  useEffect(() => {
    if (following === qc) return;
    following = qc;
    listen("otterAccounting:account", () => void qc.resetQueries({ queryKey: [KEY] }));
    // What waited here was sent: the lists have it now.
    listen("otterAccounting:changed", () => void refresh(qc));
  }, [qc]);
  return useQuery({ queryKey: [KEY, "status"], queryFn: accountingApi.status });
}

/** After a change: everything shown of the ledger is asked for again. */
export const refresh = (qc: QueryClient, workspace?: string) =>
  qc.invalidateQueries({
    predicate: ({ queryKey }) =>
      queryKey[0] === KEY &&
      queryKey[1] !== "status" &&
      (queryKey[1] === "workspaces" || workspace === undefined || queryKey[2] === workspace),
  });

export function useRefresh() {
  const qc = useQueryClient();
  return (workspace?: string) => refresh(qc, workspace);
}

/** Shows the list as this device last saw it until Accounting answers. */
function useSaved(
  queryKey: QueryKey,
  enabled: boolean,
  what: Kept,
  workspace?: string,
  query?: EntryQuery,
  shape: (data: unknown) => unknown = (body) => (body as { data: unknown }).data,
) {
  const qc = useQueryClient();
  const key = JSON.stringify(queryKey);
  const asked = JSON.stringify(query);
  useEffect(() => {
    const queryKey = JSON.parse(key) as QueryKey;
    if (!enabled || qc.getQueryData(queryKey) !== undefined) return;
    void accountingApi
      .saved(what, workspace, asked ? (JSON.parse(asked) as EntryQuery) : undefined)
      .then((saved) => {
        if (saved && qc.getQueryData(queryKey) === undefined)
          qc.setQueryData(queryKey, shape(saved.data), { updatedAt: saved.at });
      })
      .catch(() => {});
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `shape` is each caller's constant.
  }, [qc, key, enabled, what, workspace, asked]);
}

export function useWorkspaces(enabled: boolean) {
  useSaved([KEY, "workspaces"], enabled, "workspaces");
  return useQuery({
    queryKey: [KEY, "workspaces"],
    queryFn: accountingApi.workspaces,
    enabled,
    retry: false,
    staleTime: 60_000,
  });
}

export function useOverview(workspace: string | undefined) {
  useSaved([KEY, "overview", workspace], Boolean(workspace), "overview", workspace);
  return useQuery({
    queryKey: [KEY, "overview", workspace],
    queryFn: () => accountingApi.overview(workspace!),
    enabled: Boolean(workspace),
    retry: false,
    staleTime: 30_000,
  });
}

export function useCategories(workspace: string | undefined) {
  useSaved([KEY, "categories", workspace], Boolean(workspace), "categories", workspace);
  return useQuery({
    queryKey: [KEY, "categories", workspace],
    queryFn: () => accountingApi.categories(workspace!),
    enabled: Boolean(workspace),
    retry: false,
    staleTime: 5 * 60_000,
  });
}

/** The ledger's entries for a filter, a page at a time as the list is scrolled. */
export function useEntries(workspace: string | undefined, filter: EntryFilter) {
  const queryKey = [KEY, "entries", workspace, filter];
  const first: EntryQuery = { ...filter, limit: PAGE };
  useSaved(queryKey, Boolean(workspace), "entries", workspace, first, (body) => ({
    pages: [body],
    pageParams: [null],
  }));
  return useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) =>
      accountingApi.entries(workspace!, { ...first, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: null as string | null,
    getNextPageParam: (last: EntryList) => last.pagination.nextCursor,
    enabled: Boolean(workspace),
    retry: false,
    staleTime: 30_000,
  });
}

export function useEntry(workspace: string | undefined, id: string | null) {
  return useQuery({
    queryKey: [KEY, "entry", workspace, id],
    queryFn: () => accountingApi.entry(workspace!, id!),
    enabled: Boolean(workspace && id),
    retry: false,
  });
}

/** Entries made while Accounting couldn't be reached, still to be sent. */
export function useWaiting(workspace: string | undefined) {
  return useQuery({
    queryKey: [KEY, "waiting", workspace],
    queryFn: () => accountingApi.waiting(workspace!),
    enabled: Boolean(workspace),
  });
}

/** Your own Enable Banking application: none until you bring one. */
export function useBankApplication(enabled = true) {
  return useQuery({
    queryKey: [KEY, "bank"],
    queryFn: accountingApi.bankApplication,
    enabled,
    retry: false,
    staleTime: 60_000,
  });
}

/** A workspace's bank connections. `watching`: asked again every few seconds, while one is being made. */
export function useFeeds(workspace: string | undefined, watching = false) {
  return useQuery({
    queryKey: [KEY, "feeds", workspace],
    queryFn: () => accountingApi.feeds(workspace!),
    enabled: Boolean(workspace),
    retry: false,
    staleTime: 60_000,
    refetchInterval: watching ? 3_000 : false,
  });
}

/** A workspace's proofs: every one, or those attached to no entry yet. */
export function useProofs(workspace: string | undefined, unmatched = false) {
  return useQuery({
    queryKey: [KEY, "proofs", workspace, unmatched],
    queryFn: () => accountingApi.proofs(workspace!, unmatched),
    enabled: Boolean(workspace),
    retry: false,
    staleTime: 60_000,
  });
}

/** Each waiting proof that has been read, with the one entry it looks to be for. */
export function useProofMatches(workspace: string | undefined) {
  return useQuery({
    queryKey: [KEY, "proofMatches", workspace],
    queryFn: () => accountingApi.proofMatches(workspace!),
    enabled: Boolean(workspace),
    retry: false,
    staleTime: 60_000,
  });
}

export function useTabs(workspace: string | undefined) {
  return useQuery({
    queryKey: [KEY, "tabs", workspace],
    queryFn: () => accountingApi.tabs(workspace!),
    enabled: Boolean(workspace),
    retry: false,
    staleTime: 60_000,
  });
}

export function useForecast(workspace: string | undefined) {
  return useQuery({
    queryKey: [KEY, "forecast", workspace],
    queryFn: () => accountingApi.forecast(workspace!),
    enabled: Boolean(workspace),
    retry: false,
    staleTime: 60_000,
  });
}

export function useRules(workspace: string | undefined) {
  return useQuery({
    queryKey: [KEY, "rules", workspace],
    queryFn: () => accountingApi.rules(workspace!),
    enabled: Boolean(workspace),
    retry: false,
    staleTime: 60_000,
  });
}

/** Pairs of entries that look like one transfer each. */
export function useTransfers(workspace: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: [KEY, "transfers", workspace],
    queryFn: () => accountingApi.transfers(workspace!),
    enabled: enabled && Boolean(workspace),
    retry: false,
    staleTime: 30_000,
  });
}

export function useHistory(workspace: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: [KEY, "history", workspace],
    queryFn: () => accountingApi.history(workspace!),
    enabled: enabled && Boolean(workspace),
    retry: false,
  });
}
