import type { Events } from "@otter/contracts/events";
import { useQueryClient, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { useEffect } from "react";

import { listen } from "./bridge.ts";
import { shareQuerySubscription } from "./query-subscription.ts";
import { useLatest } from "./use-latest.ts";

type Saved = { at: number; data: unknown } | null;
type Load = () => Promise<Saved>;

/** A saved list can follow a network failure, but never a newer result, account, or cache row. */
export function extensionQueries({
  key,
  account,
  changed,
  refresh,
}: {
  key: string;
  account: keyof Events;
  changed: keyof Events;
  refresh: (client: QueryClient) => Promise<unknown>;
}) {
  const sessions = new WeakMap<QueryClient, object>();
  const root = { queryKey: [key] };
  const searches = { queryKey: ["palette-search", key] };
  const capture = (client: QueryClient) => {
    const session = sessions.get(client);
    return () => Boolean(session && sessions.get(client) === session);
  };

  const follow = shareQuerySubscription((client) => {
    let active = true;
    const offAccount = listen(account, () => {
      if (!active) return;
      sessions.set(client, {});
      client.removeQueries(searches);
      // Only status belongs to the new account. Old observers can still be mounted here.
      client.removeQueries({ ...root, predicate: (query) => query.queryKey[1] !== "status" });
      void client.resetQueries({ queryKey: [key, "status"] });
    });
    let offChanges: () => void;
    try {
      offChanges = listen(changed, () => {
        if (active) void refresh(client);
      });
    } catch (error) {
      active = false;
      offAccount();
      throw error;
    }
    sessions.set(client, {});
    return () => {
      active = false;
      sessions.delete(client);
      // A disabled extension can miss account events. Allow an immediate React remount.
      queueMicrotask(() => {
        if (sessions.has(client)) return;
        client.removeQueries(root);
        client.removeQueries(searches);
      });
      try {
        offChanges();
      } finally {
        offAccount();
      }
    };
  });

  async function restore(
    client: QueryClient,
    queryKey: QueryKey,
    load: Load,
    active: () => boolean,
  ) {
    const { queryHash } = client.defaultQueryOptions({ queryKey });
    const cache = client.getQueryCache();
    const row = cache.get(queryHash);
    if (!row || row.state.data !== undefined) return;
    const current = capture(client);
    try {
      const saved = await load();
      if (
        saved &&
        current() &&
        active() &&
        row === cache.get(queryHash) &&
        row.state.data === undefined
      )
        client.setQueryData(queryKey, saved.data, { updatedAt: saved.at });
    } catch {
      // A missing or unreadable local copy leaves the network query in charge.
    }
  }

  function useSaved(queryKey: QueryKey, enabled: boolean, load: Load) {
    const client = useQueryClient();
    const { queryHash } = client.defaultQueryOptions({ queryKey });
    const request = useLatest({ queryKey, load, queryHash, enabled });
    useEffect(() => {
      if (!enabled) return;
      const stop = follow(client);
      let active = true;
      const { queryKey, load } = request.current;
      void restore(
        client,
        queryKey,
        load,
        () => active && request.current.enabled && request.current.queryHash === queryHash,
      );
      return () => {
        active = false;
        stop();
      };
    }, [client, queryHash, enabled, request]);
  }

  function useEvents() {
    const client = useQueryClient();
    useEffect(() => follow(client), [client]);
  }
  return { follow, capture, restore, useEvents, useSaved };
}
