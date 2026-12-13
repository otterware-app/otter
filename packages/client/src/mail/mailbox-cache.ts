import { mailboxPrincipal } from "@otter/contracts/mail";
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { queryKeys } from "./query-keys.ts";
import type { MailAccount } from "./types.ts";
import { forgetMailboxActions } from "./undo.ts";

export function principalFor(accounts: MailAccount[] | undefined, id: string) {
  const account = accounts?.find((a) => a.id === id);
  return account && mailboxPrincipal(account);
}

export function cachedPrincipal(client: QueryClient, id: string) {
  return principalFor(client.getQueryData<MailAccount[]>(queryKeys.accounts()), id);
}

function changedMailboxes(before: MailAccount[], accounts: MailAccount[]) {
  const previous = new Map(before.map((account) => [account.id, mailboxPrincipal(account)]));
  const current = new Map(accounts.map((account) => [account.id, mailboxPrincipal(account)]));
  const changed = new Set<string>();
  for (const { id, aliasMailboxes } of [...before, ...accounts]) {
    if (previous.get(id) === current.get(id)) continue;
    changed.add(id);
    // Search and sender pictures can be keyed by the alias address itself.
    for (const alias of aliasMailboxes ?? []) {
      const address = alias.address.toLowerCase();
      if (!current.has(address) && !previous.has(address)) changed.add(address);
    }
  }
  return changed;
}

function affected([kind, account, , ids]: QueryKey, changed: Set<string>) {
  switch (kind) {
    case "gmail:combinedMessages":
    case "gmail:combinedCounts":
      return Array.isArray(account) && account.some((rule) => changed.has(rule.accountId));
    case "gmail-search":
      return Array.isArray(ids) && ids.some((id) => changed.has(id));
    case "gmail:searchMessages":
      return !account || changed.has(String(account));
    case "gmail:schedules":
    case "gmail:suggestContacts":
      return true;
    default:
      return (
        typeof kind === "string" &&
        kind.startsWith("gmail:") &&
        typeof account === "string" &&
        changed.has(account)
      );
  }
}

/** Reset while the account update is being delivered. Invalidation keeps old bodies visible
 * until the next successful read, and a delayed response can otherwise refill the cache. */
export function watchMailboxCache(client: QueryClient) {
  let previous = client.getQueryData<MailAccount[]>(queryKeys.accounts());
  return client.getQueryCache().subscribe((event) => {
    if (
      event.type !== "updated" ||
      event.action.type !== "success" ||
      event.query.queryKey[0] !== "gmail:accounts"
    )
      return;
    const accounts = client.getQueryData<MailAccount[]>(queryKeys.accounts());
    const before = previous;
    previous = accounts;
    if (!before || !accounts || accounts === before) return;
    const changed = changedMailboxes(before, accounts);
    if (!changed.size) return;
    forgetMailboxActions(changed);
    void client.resetQueries({
      predicate: (query) => affected(query.queryKey, changed),
    });
  });
}
