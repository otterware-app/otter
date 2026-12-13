import { useQuery } from "@tanstack/react-query";
import { useMemo, useSyncExternalStore } from "react";
import { followOtterAccount } from "../otter-account.ts";
import { accountsQuery } from "./accounts.ts";
import type { MailAccount } from "./types.ts";

type Identity = { userId: string | null; copy?: string };
let identity: Identity | null = null;
let stop: (() => void) | undefined;
const listeners = new Set<() => void>();

export const searchIdentity = {
  read: () => identity,
  subscribe(changed: () => void) {
    listeners.add(changed);
    stop ??= followOtterAccount(({ user, accountDataId: copy }) => {
      const userId = user?.id ?? null;
      if (identity?.userId === userId && identity.copy === copy) return;
      identity = { userId, copy };
      for (const listener of listeners) listener();
    });
    return () => {
      if (!listeners.delete(changed) || listeners.size) return;
      stop?.();
      stop = undefined;
      identity = null;
    };
  },
};

export function searchMailboxes(accounts: MailAccount[]) {
  return accounts
    .map((account) => ({
      id: account.id,
      email: account.email,
      provider: account.provider ?? "gmail",
      signedOut: !!account.signedOut,
      mail: account.services?.includes("mail") ?? true,
      aliases: account.aliasMailboxes?.map((alias) => alias.address).sort() ?? [],
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function searchProfile(
  owner: Identity | null,
  mailboxes: ReturnType<typeof searchMailboxes> | undefined,
) {
  if (!owner) return null;
  return {
    // A copy retained after expiry must not read or write standalone search history.
    userId: owner.copy && !owner.userId ? undefined : owner.userId,
    scopeKey: JSON.stringify([owner, mailboxes]),
  };
}

export function useMailSearchProfile() {
  const owner = useSyncExternalStore(searchIdentity.subscribe, searchIdentity.read);
  const { data: mailboxes } = useQuery({
    ...accountsQuery(),
    select: searchMailboxes,
    enabled: false,
  });
  return useMemo(() => searchProfile(owner, mailboxes), [owner, mailboxes]);
}
