import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { mailboxPrincipal } from "@otter/contracts/mail";
import { useMailIdentity, type MailIdentity } from "./identity.ts";
import { accountsQuery } from "./accounts.ts";
import type { MailAccount } from "./types.ts";

export function searchMailboxes(accounts: MailAccount[]) {
  return accounts
    .map((account) => ({
      id: account.id,
      email: account.email,
      provider: account.provider ?? "gmail",
      principal: mailboxPrincipal(account),
      signedOut: !!account.signedOut,
      mail: account.services?.includes("mail") ?? true,
      aliases: account.aliasMailboxes?.map((alias) => alias.address).sort() ?? [],
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function searchProfile(
  owner: MailIdentity | null,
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
  const owner = useMailIdentity();
  const { data: mailboxes } = useQuery({
    ...accountsQuery(),
    select: searchMailboxes,
    enabled: false,
  });
  return useMemo(() => searchProfile(owner, mailboxes), [owner, mailboxes]);
}
