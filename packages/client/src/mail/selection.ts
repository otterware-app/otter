import { mailboxPrincipal } from "@otter/contracts/mail";
import type { QueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { queryKeys } from "./query-keys.ts";
import type { MailAccount } from "./types.ts";

function mailboxSource(account: MailAccount | undefined) {
  return account && (mailboxPrincipal(account) ?? account.id);
}

export function cachedMailboxSource(client: QueryClient, id: string) {
  const accounts = client.getQueryData<MailAccount[]>(queryKeys.accounts());
  return mailboxSource(accounts?.find((account) => account.id === id));
}

// A direct link can arrive before accounts load. Once resolved, a reused message id
// must not select mail from a different login until the user makes a new selection.
export function useMailboxSelection(
  target: string | null,
  account: MailAccount | undefined,
  owner?: object | null,
) {
  const source = mailboxSource(account);
  const [opened, setOpened] = useState({ target, source, owner });
  if (
    target !== opened.target ||
    (!opened.owner && owner) ||
    (opened.owner === owner && opened.source === undefined && source !== undefined)
  ) {
    setOpened({ target, source, owner });
  }
  return {
    source,
    changed: target !== null && (owner !== opened.owner || source !== opened.source),
  };
}
