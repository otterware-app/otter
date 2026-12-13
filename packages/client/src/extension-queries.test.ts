import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { extensionQueries } from "./extension-queries.ts";

const events = new Map<string, Set<() => void>>();
vi.mock("./bridge.ts", () => ({
  listen(name: string, listener: () => void) {
    const listeners = events.get(name) ?? new Set();
    listeners.add(listener);
    events.set(name, listeners);
    return () => listeners.delete(listener);
  },
}));

beforeEach(() => events.clear());

const key = ["test-extension", "folders"] as const;
const searches = ["palette-search", "test-extension", "term"];
function setup() {
  const client = new QueryClient();
  const refresh = vi.fn(async () => {});
  const source = extensionQueries({
    key: key[0],
    account: "otterDrive:account",
    changed: "otterDrive:changed",
    refresh,
  });
  const stop = source.follow(client);
  const observe = () => new QueryObserver(client, { queryKey: key, enabled: false });
  observe();
  let resolve!: (value: { at: number; data: string[] }) => void;
  const local = new Promise<{ at: number; data: string[] }>((finish) => {
    resolve = finish;
  });
  const load = (active = () => true) => source.restore(client, key, () => local, active);
  const deliver = () => resolve({ at: 10, data: ["saved"] });
  return { client, source, refresh, stop, observe, load, deliver };
}

it("shares event listeners, forgets cached palette results at sign-out, and releases on disable", async () => {
  const { client, source, refresh, stop } = setup();
  const other = source.follow(client);
  client.setQueryData(searches, ["previous search"]);
  client.setQueryData(key, ["previous"]);
  client.setQueryData(["unrelated"], ["unrelated data"]);
  const current = source.capture(client);
  for (const changed of events.get("otterDrive:changed")!) changed();
  expect(refresh).toHaveBeenCalledExactlyOnceWith(client);
  for (const changed of events.get("otterDrive:account")!) changed();
  expect(current()).toBe(false);
  expect(client.getQueryData(key)).toBeUndefined();
  expect(client.getQueryData(searches)).toBeUndefined();
  client.setQueryData(key, ["next"]);
  stop();
  await Promise.resolve();
  expect(client.getQueryData(key)).toEqual(["next"]);
  other();
  await Promise.resolve();
  expect(events.get("otterDrive:account")?.size).toBe(0);
  expect(events.get("otterDrive:changed")?.size).toBe(0);
  expect(client.getQueryData(key)).toBeUndefined();
  expect(client.getQueryData(["unrelated"])).toEqual(["unrelated data"]);
  client.clear();
});

it.each(["account", "remount", "replace", "clear", "unmount", "network"])(
  "ignores an old saved copy after %s",
  async (action) => {
    const { client, source, load, stop, observe, deliver } = setup();
    let active = true;
    const pending = load(() => active);
    let stopNext: (() => void) | undefined;
    if (action === "account") for (const reset of events.get("otterDrive:account")!) reset();
    if (action === "remount") {
      stop();
      stopNext = source.follow(client);
    }
    if (action === "replace") {
      client.removeQueries({ queryKey: key });
      observe();
    }
    if (action === "clear") client.clear();
    if (action === "unmount") active = false;
    if (action === "network") client.setQueryData(key, ["fresh"]);
    deliver();
    await pending;
    expect(client.getQueryData(key)).toEqual(action === "network" ? ["fresh"] : undefined);
    stopNext?.();
    stop();
    client.clear();
  },
);

it("keeps the saved timestamp when the network fails first and never hides a fresh answer", async () => {
  const { client, load, stop, deliver, source } = setup();
  const pending = load();
  await expect(
    client.fetchQuery({
      queryKey: key,
      queryFn: async () => {
        throw new Error("offline");
      },
      retry: false,
    }),
  ).rejects.toThrow("offline");
  deliver();
  await pending;
  expect(client.getQueryData(key)).toEqual(["saved"]);
  expect(client.getQueryState(key)?.dataUpdatedAt).toBe(10);
  const extra = vi.fn(async () => null);
  await source.restore(client, key, extra, () => true);
  expect(extra).not.toHaveBeenCalled();
  stop();
  client.clear();
});

it("does not reissue an active workspace request after sign-out or respond to a disposed listener", async () => {
  const { client, source, stop, refresh } = setup();
  client.setQueryData(key, ["old"]);
  const fetch = vi.fn(async () => ["new"]);
  const unsubscribe = new QueryObserver(client, {
    queryKey: key,
    queryFn: fetch,
    staleTime: Infinity,
  }).subscribe(() => {});
  const [reset] = events.get("otterDrive:account")!;
  const [change] = events.get("otterDrive:changed")!;
  reset!();
  await Promise.resolve();
  expect(fetch).not.toHaveBeenCalled();
  expect(client.getQueryData(key)).toBeUndefined();
  unsubscribe();
  stop();
  const next = source.follow(client);
  client.setQueryData(key, ["new"]);
  reset!();
  change!();
  expect(refresh).not.toHaveBeenCalled();
  expect(client.getQueryData(key)).toEqual(["new"]);
  next();
  client.clear();
});
