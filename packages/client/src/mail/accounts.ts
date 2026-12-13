import { useEffect } from "react";
import { useQuery, useMutation, useQueryClient, queryOptions } from "@tanstack/react-query";
import { type ResourceKind } from "@otter/contracts";
import { listen } from "../bridge.ts";
import { shareQuerySubscription } from "../query-subscription.ts";
import { watchMailboxCache } from "./mailbox-cache.ts";
import { mailApi, type AddImapAccountParams, type UpdateAccountParams } from "./api.ts";
import { type MailAccount } from "./types.ts";
import { STALE_TIME, queryKeys } from "./query-keys.ts";

const followAccounts = shareQuerySubscription((client) => {
  const off = listen("gmail:accounts-changed", () => {
    void client.invalidateQueries({ queryKey: queryKeys.accounts() });
  });
  const stop = watchMailboxCache(client);
  return () => {
    stop();
    off();
  };
});

export function useAccounts() {
  const qc = useQueryClient();
  useEffect(() => followAccounts(qc), [qc]);
  return useQuery(accountsQuery());
}

export const accountsQuery = () =>
  queryOptions<MailAccount[]>({
    queryKey: queryKeys.accounts(),
    queryFn: () => {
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
      return mailApi.updateAccount(params);
    },
    onMutate: async (params) => {
      await qc.cancelQueries({ queryKey: queryKeys.accounts() });
      const prev = qc.getQueryData<MailAccount[]>(queryKeys.accounts());
      const applied = qc.setQueryData<MailAccount[]>(queryKeys.accounts(), (accounts) =>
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
      return { prev, applied };
    },
    onError: (_err, _vars, context) => {
      if (context?.prev && qc.getQueryData(queryKeys.accounts()) === context.applied)
        qc.setQueryData(queryKeys.accounts(), context.prev);
      else void qc.invalidateQueries({ queryKey: queryKeys.accounts() });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.accounts() });
    },
  });
}

/** Signs in to an address (or a new account), asking for `services` when given. */
export function useAddAccount(provider: "gmail" | "outlook" = "gmail") {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input?: string | { email?: string; services?: ResourceKind[] }) => {
      const { email, services } = typeof input === "object" ? input : { email: input };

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
      return mailApi.removeAccount(accountId);
    },
    onMutate: async (accountId) => {
      await qc.cancelQueries({ queryKey: queryKeys.accounts() });
      const prev = qc.getQueryData<MailAccount[]>(queryKeys.accounts());
      const applied = qc.setQueryData<MailAccount[]>(queryKeys.accounts(), (accounts) =>
        (accounts ?? []).filter((a) => a.id !== accountId),
      );
      return { prev, applied };
    },
    onError: (_err, _vars, context) => {
      if (context?.prev && qc.getQueryData(queryKeys.accounts()) === context.applied)
        qc.setQueryData(queryKeys.accounts(), context.prev);
      else void qc.invalidateQueries({ queryKey: queryKeys.accounts() });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.accounts() });
    },
  });
}
