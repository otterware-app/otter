import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { useEffect } from "react";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { OtterAccountState, ResourceKind, SharedMailAccess } from "@otter/contracts";
import type { MailAccount } from "@otter/contracts/mail-model";
import { eventStream, ipc, listen } from "./bridge.ts";
import { useOtterAccount } from "./otter-account.ts";
import { shareQuerySubscription } from "./query-subscription.ts";

// Mail updates and optimistic aliases use the same local account list as Calendar.
export const connectionAccountsKey = ["gmail:accounts"] as const;
export const accountsQuery = () =>
  queryOptions({
    queryKey: connectionAccountsKey,
    queryFn: () => ipc("connections:accounts"),
    staleTime: 30_000,
  });

const followAccounts = shareQuerySubscription((client) =>
  listen("gmail:accounts-changed", () => {
    void client.invalidateQueries({ queryKey: connectionAccountsKey });
  }),
);

export function useConnectionAccounts() {
  const client = useQueryClient();
  useEffect(() => followAccounts(client), [client]);
  return useQuery(accountsQuery());
}

const CONNECTIONS = ["connections"] as const;

const follow = shareQuerySubscription((client) => {
  const changes = [
    "connections:changed",
    "gmail:accounts-changed",
    "agent:providersChanged",
    "catalog:changed",
    "preferences:uiChanged",
  ] as const;
  const fiber = Effect.runFork(
    Stream.mergeAll(
      changes.map((channel) => eventStream(channel)),
      { concurrency: "unbounded" },
    ).pipe(
      Stream.runForEach(() =>
        Effect.sync(() => void client.invalidateQueries({ queryKey: CONNECTIONS })),
      ),
    ),
  );
  return () => fiber.interruptUnsafe();
});

export function useConnections() {
  const qc = useQueryClient();
  useEffect(() => follow(qc), [qc]);
  const account = useOtterAccount();
  const owner = account?.user ? (account.accountDataId ?? null) : null;
  return useQuery({
    queryKey: [...CONNECTIONS, account?.accountDataId, owner],
    gcTime: 0,
    queryFn: () => ipc("connections:list", { owner }),
    staleTime: 5 * 60_000,
    enabled: account !== null,
  });
}

export function useConnectionProviders() {
  const client = useQueryClient();
  useEffect(() => follow(client), [client]);
  return useQuery({
    queryKey: [...CONNECTIONS, "providers"],
    queryFn: () => ipc("connections:providers"),
    staleTime: 5 * 60_000,
  });
}

function ownerOf(account: OtterAccountState | null) {
  if (!account) throw new Error("Wait for your accounts to load.");
  if (!account.user && account.accountDataId)
    throw new Error("Sign in to your Otter account again.");
  return account.accountDataId ?? null;
}

type Account = Pick<MailAccount, "id" | "provider" | "services">;
const providerOf = (account: Account) =>
  account.provider === "imap" ? "imap" : account.provider === "outlook" ? "microsoft" : "google";

type SignIn =
  | { provider: "google" | "microsoft"; services: ResourceKind[] }
  | {
      account: Account;
      services?: ResourceKind[];
      sharedMail?: SharedMailAccess;
    };

function useConnectionMutation<Input, Result>(
  run: (input: Input, owner: string | null) => Promise<Result>,
) {
  const state = useOtterAccount();
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: ({ input, owner }: { input: Input; owner: string | null }) => run(input, owner),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: connectionAccountsKey });
    },
  });

  async function mutateAsync(input: Input) {
    const owner = ownerOf(state);
    let current = true;
    // Another tab can switch profiles between core's reply and this window applying the choice.
    const off = listen("otter:state", (next) => {
      if ((next.accountDataId ?? null) !== owner || (!next.user && next.accountDataId))
        current = false;
    });
    try {
      const result = await mutation.mutateAsync({ input, owner });
      if (!current) throw new Error("The Otter account changed.");
      return result;
    } finally {
      off();
    }
  }

  return { isPending: mutation.isPending, mutateAsync, owner: mutation.variables?.owner };
}

export function useConnectionSignIn() {
  const mutation = useConnectionMutation((params: SignIn, owner) => {
    if ("provider" in params) return ipc("connections:connect", { ...params, owner });
    const { account, services = account.services } = params;
    return ipc("connections:reauthorize", {
      provider: providerOf(account),
      id: account.id,
      ...(params.sharedMail && { sharedMail: params.sharedMail }),
      services: services?.length ? services : undefined,
      owner,
    });
  });
  return {
    ...mutation,
    cancel: async () => {
      if (mutation.owner !== undefined)
        await ipc("connections:cancelSignIn", { owner: mutation.owner });
    },
  };
}

export function useDisconnectAccount() {
  return useConnectionMutation((account: Account, owner) =>
    ipc("connections:disconnect", {
      provider: providerOf(account),
      id: account.id,
      owner,
    }),
  );
}
