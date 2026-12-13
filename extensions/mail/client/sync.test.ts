import { QueryClient, QueryObserver, type QueryKey } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { queryKeys } from "./query-keys.ts";
import { refreshAfterSync, summarizeSync, syncStatusPollMs, watchSync } from "./sync.ts";
import type { SyncStatus } from "./types.ts";

const mocks = vi.hoisted(() => ({ listen: vi.fn(), syncAccount: vi.fn() }));
vi.mock("@otter/client/bridge", () => ({ listen: mocks.listen }));
vi.mock("./api.ts", () => ({ mailApi: { syncAccount: mocks.syncAccount } }));

const key = (accountId: string) => ["gmail:syncStatus", accountId];

function status(accountId: string, revision: number, patch: Partial<SyncStatus> = {}): SyncStatus {
  return {
    accountId,
    revision,
    syncing: false,
    phase: "idle",
    synced: 0,
    total: null,
    lastSyncAt: null,
    fullSyncDone: false,
    error: null,
    signInNeeded: false,
    download: null,
    ...patch,
  };
}

function update(qc: QueryClient, accountId: string, revision: number, patch?: Partial<SyncStatus>) {
  return qc.setQueryData<SyncStatus>(key(accountId), status(accountId, revision, patch))!;
}

function invalidated(qc: QueryClient, queryKey: QueryKey) {
  return qc.getQueryState(queryKey)?.isInvalidated;
}

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

it("keeps background sync activity separate from visible progress", () => {
  const checking = status("a", 0, { phase: "incremental", syncing: true });
  const full = status("a", 0, { phase: "full", syncing: true, synced: 2, total: 4 });
  const offline = status("b", 0, { download: { done: 3, total: 5 } });
  expect(summarizeSync([undefined, checking])).toEqual({
    anySyncing: true,
    syncing: false,
    label: "",
  });
  expect(summarizeSync([offline])).toEqual({
    anySyncing: false,
    syncing: true,
    label: "Downloading messages 3 of 5",
  });
  expect(summarizeSync([full]).label).toBe("Syncing 2 of ~4");
  expect(summarizeSync([offline, full]).label).toBe("Syncing 2 accounts…");
  expect([checking, offline, undefined].map(syncStatusPollMs)).toEqual([1500, 4000, 10_000]);
});

it("isolates revision history by window, cache lifetime and view", () => {
  const labels = queryKeys.labels("a");
  for (const qc of [new QueryClient(), new QueryClient()]) {
    qc.setQueryData(labels, []);
    const first = update(qc, "a", 1);
    refreshAfterSync(qc, "account", [first]);
    expect(invalidated(qc, labels)).toBe(false);
    const next = update(qc, "a", 2);
    refreshAfterSync(qc, "account", [next]);
    expect(invalidated(qc, labels)).toBe(true);
    qc.setQueryData(labels, []);
    refreshAfterSync(qc, "combined", [next]);
    expect(invalidated(qc, labels)).toBe(false);
    qc.removeQueries({ queryKey: key("a") });
    const replacement = update(qc, "a", 0);
    refreshAfterSync(qc, "account", [replacement]);
    refreshAfterSync(qc, "account", [next]);
    expect(invalidated(qc, labels)).toBe(false);
  }
});

it("throttles long syncs, catches up on idle and ignores progress without mailbox changes", () => {
  const qc = new QueryClient();
  const messages = queryKeys.messages("a", "INBOX");
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const poll = (revision: number, syncing: boolean) => {
    qc.setQueryData(messages, []);
    refreshAfterSync(qc, "account", [update(qc, "a", revision, { syncing })]);
    return invalidated(qc, messages);
  };
  expect(poll(0, true)).toBe(false);
  expect(poll(1, true)).toBe(true);
  vi.setSystemTime(7999);
  expect(poll(2, true)).toBe(false);
  vi.setSystemTime(8000);
  expect(poll(2, true)).toBe(true);
  expect(poll(3, true)).toBe(false);
  expect(poll(3, false)).toBe(true);
  expect(poll(3, false)).toBe(false);
});

it("refreshes changed labels and threads and invalidates each shared list once per batch", () => {
  const qc = new QueryClient();
  const spy = vi.spyOn(qc, "invalidateQueries");
  refreshAfterSync(
    qc,
    "combined",
    ["a", "b", "c"].map((id) => update(qc, id, 0)),
  );
  refreshAfterSync(qc, "combined", [update(qc, "a", 1), update(qc, "b", 1), update(qc, "c", 0)]);
  expect(spy.mock.calls.map(([filter]) => filter?.queryKey)).toEqual([
    queryKeys.labels("a"),
    ["gmail:thread", "a"],
    queryKeys.labels("b"),
    ["gmail:thread", "b"],
    ["gmail:combinedMessages"],
    ["gmail:combinedCounts"],
    ["gmail:searchMessages"],
  ]);
});

it("watches only listed accounts and leaves global observation passive", () => {
  const qc = new QueryClient();
  update(qc, "a", 0);
  update(qc, "b", 0);
  const unsubscribe = vi.fn();
  mocks.listen.mockReturnValue(unsubscribe);
  const stop = watchSync(qc, ["a"], false);
  const second = watchSync(qc, ["a"], false);
  expect(mocks.listen).toHaveBeenCalledOnce();
  second!();
  expect(unsubscribe).not.toHaveBeenCalled();
  expect(mocks.syncAccount).not.toHaveBeenCalled();
  const [event, started] = mocks.listen.mock.calls[0];
  expect(event).toBe("gmail:sync-started");
  started();
  expect(invalidated(qc, key("a"))).toBe(true);
  expect(invalidated(qc, key("b"))).toBe(false);
  stop!();
  expect(unsubscribe).toHaveBeenCalledOnce();
  update(qc, "a", 1);
  started();
  expect(invalidated(qc, key("a"))).toBe(false);
});

it.each(["first", "subsequent"])("replaces a stale %s poll when a sync starts", async (phase) => {
  const qc = new QueryClient();
  const old = phase === "first" ? status("a", 0) : update(qc, "a", 0);
  const next = status("a", 1, { syncing: true });
  let release!: () => void;
  const polling = new Promise<SyncStatus>((resolve) => {
    release = () => resolve(old);
  });
  const read = vi.fn().mockReturnValueOnce(polling).mockResolvedValue(next);
  const observer = new QueryObserver(qc, { queryKey: key("a"), queryFn: read });
  const unsubscribe = observer.subscribe(() => {});
  mocks.listen.mockReturnValue(() => {});
  const stop = watchSync(qc, ["a"], false);
  try {
    expect(read).toHaveBeenCalledTimes(1);
    mocks.listen.mock.calls[0][1]();
    release();
    await vi.waitFor(() => expect(qc.getQueryData(key("a"))).toEqual(next));
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    stop!();
    unsubscribe();
  }
});

it("isolates failed sync requests and ignores completion after replacement or unmount", async () => {
  const qc = new QueryClient();
  const ids = ["failed", "current", "replaced", "unmounted"];
  for (const id of ids) update(qc, id, 0);
  mocks.listen.mockImplementation(() => () => {});
  mocks.syncAccount.mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
  const stop = watchSync(qc, ids.slice(0, 3), true);
  const dispose = watchSync(qc, ["unmounted"], true);
  dispose!();
  qc.removeQueries({ queryKey: key("replaced") });
  update(qc, "replaced", 0);
  await Promise.resolve();
  stop!();
  expect(mocks.syncAccount.mock.calls.map(([id]) => id)).toEqual(ids);
  expect(ids.map((id) => invalidated(qc, key(id)))).toEqual([false, true, false, false]);
});
