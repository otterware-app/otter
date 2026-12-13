import { useEffect, useState } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type {
  CatalogChange,
  CatalogInvocation,
  CatalogRequest,
  CatalogSnapshot,
} from "@otterware/sdk/host";
import { ipc, listen } from "./bridge.ts";
import { followOtterAccount } from "./otter-account.ts";

const directory = (owner: string | null) => ["catalog", owner] as const;
const request = ({ owner, revision }: CatalogRequest) => ({ owner, revision });

export const catalog = {
  inspect: (owner: string, json: string) => ipc("catalog:inspect", { owner, json }),
  search: (session: CatalogRequest, id: string, contributionId: string, query: string) =>
    ipc("catalog:search", { ...request(session), id, contributionId, query }),
  invoke: (session: CatalogRequest, invocation: CatalogInvocation) =>
    ipc("catalog:invoke", { ...request(session), invocation }),
  change: async (client: QueryClient, session: CatalogRequest, change: CatalogChange) => {
    const next = await ipc("catalog:change", { ...request(session), change });
    const key = directory(session.owner);
    client.setQueryData<CatalogSnapshot>(key, (current) =>
      current && current.revision < next.revision ? next : current,
    );
    return next;
  },
};

export function useCatalog() {
  const client = useQueryClient();
  const [attempt, retry] = useState(0);
  const [result, setAccount] = useState<{
    attempt: number;
    owner: string | null;
    email?: string;
    error?: Error;
  }>();
  const account = result?.attempt === attempt ? result : undefined;
  useEffect(
    () =>
      followOtterAccount(
        (state) =>
          setAccount({
            attempt,
            owner: state.user ? (state.accountDataId ?? null) : null,
            email: state.user?.email,
          }),
        (error) =>
          setAccount({
            attempt,
            owner: null,
            error: error instanceof Error ? error : new Error("Couldn’t read this account."),
          }),
      ),
    [attempt],
  );
  const owner = account?.owner ?? null;
  useEffect(() => {
    if (!owner) return;
    return listen("catalog:changed", (event) => {
      if (event.owner !== owner) return;
      const key = { queryKey: directory(owner) };
      void client.cancelQueries(key).then(() => client.invalidateQueries(key));
    });
  }, [client, owner]);
  const query = useQuery({
    queryKey: directory(owner),
    networkMode: "always",
    enabled: !!owner,
    queryFn: async () => {
      if (!owner) throw new Error("Sign in to manage extensions.");
      const snapshot = await ipc("catalog:list", { owner });
      const current = client.getQueryData<CatalogSnapshot>(directory(owner));
      return current && current.revision > snapshot.revision ? current : snapshot;
    },
    gcTime: 0,
    staleTime: Infinity,
    retry: false,
  });
  return {
    owner,
    email: account?.email,
    snapshot: query.isError ? undefined : query.data,
    loading: !account || query.isLoading,
    error: account?.error ?? query.error,
    refresh: account?.error ? () => retry((value) => value + 1) : query.refetch,
  };
}

export function recordsQuery(
  session: CatalogRequest,
  activation: string,
  invocation: Extract<CatalogInvocation, { action: "list" }>,
) {
  return {
    queryKey: ["catalog-records", session.owner, session.revision, activation, invocation] as const,
    networkMode: "always" as const,
    queryFn: () => catalog.invoke(session, invocation).then(({ records }) => records),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  };
}
