import { useEffect } from "react";
import {
  queryOptions,
  skipToken,
  useQuery,
  useQueries,
  useQueryClient,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";
import { listen } from "@otter/client/bridge";
import { mailApi } from "./api.ts";
import { type SyncStatus } from "./types.ts";
import { queryKeys } from "./query-keys.ts";

export function syncStatusPollMs(status: SyncStatus | undefined): number {
  if (status?.syncing) return 1500;
  return status?.download ? 4000 : 10_000;
}

const statusKey = (id: string | null) => ["gmail:syncStatus", id] as const;

function cachedStatus(qc: QueryClient, id: string) {
  const { queryHash } = qc.defaultQueryOptions({ queryKey: statusKey(id) });
  return qc.getQueryCache().get<SyncStatus>(queryHash);
}

function syncQuery(accountId: string | null) {
  return queryOptions<SyncStatus>({
    queryKey: statusKey(accountId),
    queryFn: accountId === null ? skipToken : () => mailApi.getSyncStatus(accountId),
    // Keep an idle poll so timer-driven syncs are still noticed.
    refetchInterval: (query) => syncStatusPollMs(query.state.data),
  });
}

/** Observe without starting a sync. A selector lets the screen skip unrelated progress updates. */
export function useSyncStatus<T = SyncStatus>(
  accountId: string | null,
  select?: (status: SyncStatus) => T,
): T | null {
  return useQuery({ ...syncQuery(accountId), select }).data ?? null;
}

type List = "account" | "combined";
type Position = { revision: number; at: number };
type SyncState = {
  progress: WeakMap<Query<SyncStatus>, Partial<Record<List, Position>>>;
  observers: Map<string, number>;
  unsubscribe?: () => void;
};

// Each window and each cached status has its own baseline. Removing the query drops its history.
const clients = new WeakMap<QueryClient, SyncState>();
const LIST_REFRESH_MS = 8000;

function stateFor(qc: QueryClient) {
  let state = clients.get(qc);
  if (!state) {
    state = { progress: new WeakMap(), observers: new Map() };
    clients.set(qc, state);
  }
  return state;
}

export function refreshAfterSync(
  qc: QueryClient,
  list: List,
  statuses: (SyncStatus | undefined)[],
) {
  const { progress } = stateFor(qc);
  let changed = false;
  const now = Date.now();
  for (const status of statuses) {
    if (!status) continue;
    const { accountId, revision } = status;
    const query = cachedStatus(qc, accountId);
    if (!query || query.state.data !== status) continue;
    const positions = progress.get(query) ?? {};
    const previous = positions[list];
    if (!previous) {
      positions[list] = { revision, at: -Infinity };
      progress.set(query, positions);
      continue;
    }
    // A refetch reloads every page. Throttle a long sync, then catch up immediately on idle.
    if (revision === previous.revision || (status.syncing && now - previous.at < LIST_REFRESH_MS))
      continue;
    positions[list] = { revision, at: now };
    changed = true;
    if (list === "account") void qc.invalidateQueries({ queryKey: ["gmail:messages", accountId] });
    void qc.invalidateQueries({ queryKey: queryKeys.labels(accountId) });
    void qc.invalidateQueries({ queryKey: ["gmail:thread", accountId] });
  }
  if (!changed) return;
  if (list === "combined") void qc.invalidateQueries({ queryKey: ["gmail:combinedMessages"] });
  void qc.invalidateQueries({ queryKey: ["gmail:combinedCounts"] });
  void qc.invalidateQueries({ queryKey: ["gmail:searchMessages"] });
}

function refreshStatus(qc: QueryClient, id: string) {
  const queryKey = statusKey(id);
  const state = qc.getQueryState(queryKey);
  // Invalidation alone reuses an in-flight first poll, which can predate the sync.
  if (state?.fetchStatus === "fetching" && state.data === undefined)
    void qc.cancelQueries({ queryKey, exact: true });
  void qc.invalidateQueries({ queryKey });
}

export function watchSync(qc: QueryClient, accountIds: string[], start: boolean) {
  if (!accountIds.length) return;
  const state = stateFor(qc);
  const { observers } = state;
  for (const id of accountIds) observers.set(id, (observers.get(id) ?? 0) + 1);
  state.unsubscribe ??= listen("gmail:sync-started", () => {
    for (const id of observers.keys()) refreshStatus(qc, id);
  });
  let active = true;
  if (start) {
    for (const id of accountIds) {
      const before = qc.getQueryState(statusKey(id));
      void mailApi
        .syncAccount(id)
        .then(() => {
          if (active && before && before === qc.getQueryState(statusKey(id))) refreshStatus(qc, id);
        })
        .catch(() => {
          // The next status poll recovers from a failed request and reports mailbox errors.
        });
    }
  }
  return () => {
    if (!active) return;
    active = false;
    for (const id of accountIds) {
      const count = observers.get(id)!;
      if (count === 1) observers.delete(id);
      else observers.set(id, count - 1);
    }
    if (!observers.size) {
      state.unsubscribe?.();
      state.unsubscribe = undefined;
    }
  };
}

function useMailSync(accountIds: string[], view: List | "global") {
  const qc = useQueryClient();
  const statuses = useQueries({ queries: accountIds.map(syncQuery) }).map((r) => r.data);
  // Screens can rebuild this array on each render without starting another sync.
  const ids = JSON.stringify(accountIds);
  const start = view !== "global";
  useEffect(() => watchSync(qc, JSON.parse(ids), start), [qc, ids, start]);
  useEffect(() => {
    if (view !== "global") refreshAfterSync(qc, view, statuses);
  }, [qc, view, statuses]);
  return statuses;
}

export function useAccountSync(accountId: string | null): SyncStatus | null {
  return useMailSync(accountId ? [accountId] : [], "account")[0] ?? null;
}

export function useSyncAccountLabels(accountIds: string[], enabled: boolean): void {
  useMailSync(enabled ? accountIds : [], "combined");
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

export function summarizeSync(statuses: (SyncStatus | undefined)[]) {
  const anySyncing = statuses.some((status) => status?.syncing === true);
  const active = statuses.filter(
    (s): s is SyncStatus => (s?.syncing === true && s.phase === "full") || s?.download != null,
  );
  if (active.length === 0) return { anySyncing, syncing: false, label: "" };
  return {
    anySyncing,
    syncing: true,
    label: active.length === 1 ? syncLabel(active[0]) : `Syncing ${active.length} accounts…`,
  };
}

export function useGlobalSyncStatus(accountIds: string[]) {
  return summarizeSync(useMailSync(accountIds, "global"));
}
