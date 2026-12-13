import { useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { followOtterAccount } from "@otter/client/otter-account";
import { accountsQuery } from "./accounts.ts";
import { cachedPrincipal, principalFor } from "./mailbox-cache.ts";

export type MailIdentity = { userId: string | null; copy?: string };
let identity: MailIdentity | null = null;
let stop: (() => void) | undefined;
const listeners = new Set<() => void>();

export const mailIdentity = {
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

export function useMailIdentity() {
  return useSyncExternalStore(mailIdentity.subscribe, mailIdentity.read);
}

/** Keep an open editor attached to its original account, including after a reconnect. */
export function useEditorIdentity(accountId: string | null) {
  const client = useQueryClient();
  const { data: accounts } = useQuery({ ...accountsQuery(), enabled: false });
  const identity = useMailIdentity();
  const [initial, setInitial] = useState(identity);
  if (!initial && identity) setInitial(identity);
  // A new message can deliberately switch senders. Keep the original login for each one.
  const [senders, setSenders] = useState(accounts);
  if (!senders && accounts) setSenders(accounts);
  const principalForSender = (id: string) => principalFor(senders, id);
  const principal = accountId ? principalForSender(accountId) : undefined;
  const mailboxChanged = !!accountId && principal !== principalFor(accounts, accountId);
  const changed =
    !!initial && (initial.userId !== identity?.userId || initial.copy !== identity.copy);
  return {
    owner: initial?.userId ? initial.copy : null,
    ready: !!initial && !changed && !mailboxChanged,
    changed: changed || mailboxChanged,
    mailboxChanged,
    principal,
    principalForSender,
    current: (id: string) => principalForSender(id) === cachedPrincipal(client, id),
  };
}
