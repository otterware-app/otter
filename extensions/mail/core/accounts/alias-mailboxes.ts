import * as Effect from "effect/Effect";
import { validAliasMailboxes, type AliasMailbox } from "@otter/contracts";

import { backendCache } from "@otter/runtime/cache";
import { attempt, evaluate } from "@otter/runtime/effects";
import { broadcast } from "@otter/runtime/events";
import { getAccount, listAccounts } from "@otter/runtime/connections/account-store";
import { mailboxSession } from "@otter/runtime/connections/session";
import {
  addressList,
  type AliasScope,
  type MailboxScope,
  type RestScope,
} from "../storage/mail-store.ts";
import { turnedOffMailboxes } from "../visibility.ts";
import type { MailAccount, MessageSummary } from "@otter/contracts/mail-model";

export function parseAliasMailboxes(value: unknown): AliasMailbox[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.flatMap((entry): AliasMailbox[] => {
    const fields = (entry ?? {}) as Record<string, unknown>;
    const text = (key: string) =>
      typeof fields[key] === "string" && fields[key].trim() ? fields[key] : undefined;
    const address = text("address")?.trim();
    if (!address?.includes("@") || seen.has(address.toLowerCase())) return [];
    seen.add(address.toLowerCase());
    const [name, color, signature] = [text("name"), text("color"), text("signature")];
    return [
      {
        address,
        ...(name ? { name } : {}),
        ...(color ? { color } : {}),
        ...(signature ? { signature } : {}),
      },
    ];
  });
}

/** The alias mailbox a message is for: the first of theirs in To, then in Cc, then where it was delivered. */
export function aliasMailboxFor(
  aliases: AliasMailbox[],
  message: Pick<MessageSummary, "to" | "cc" | "deliveredTo">,
): AliasMailbox | undefined {
  const byAddress = new Map(aliases.map((alias) => [alias.address.toLowerCase(), alias]));
  const first = (list: string | undefined) =>
    addressList(list ?? "")
      .map((address) => byAddress.get(address))
      .find(Boolean);
  return (
    first(message.to) ??
    first(message.cc) ??
    message.deliveredTo?.map((address) => byAddress.get(address)).find(Boolean)
  );
}

export function aliasScopeOf(parent: MailAccount | null, alias: string): AliasScope {
  return {
    address: alias.toLowerCase(),
    sendAs: (parent?.sendAs ?? []).map((a) => a.toLowerCase()),
  };
}

export const aliasScope = Effect.fnUntraced(function* (accountId: string, alias: string) {
  const owner = mailboxSession(accountId);
  const account = yield* attempt(() => getAccount(accountId));
  yield* evaluate(owner.assertActive);
  return aliasScopeOf(account, alias);
});

/**
 * Parents, by address lower-cased, whose tab leaves out their alias mailboxes' mail: the
 * renderer's synced UI preference `mail:alias-mail-apart`.
 */
const apart = backendCache(() => new Set<string>());

export function followAliasMailApart(value: string | undefined): void {
  let next: string[] = [];
  try {
    const parsed: unknown = JSON.parse(value ?? "[]");
    if (Array.isArray(parsed)) next = parsed.filter((e): e is string => typeof e === "string");
  } catch {
    // Unreadable: every parent shows all of its mail.
  }
  const current = apart();
  const addresses = new Set(next);
  if (addresses.size === current.size && next.every((key) => current.has(key))) return;
  current.clear();
  for (const address of addresses) current.add(address);
  broadcast("gmail:mail-changed");
}

/**
 * The parent's tab without its alias mailboxes' mail, when it's set apart and has any turned on:
 * a turned-off one's mail stays in the parent, or it would be nowhere.
 */
function restScopeOf(
  account: MailAccount | undefined,
  accounts: MailAccount[],
): RestScope | undefined {
  if (!account || !apart().has(account.email.toLowerCase())) return undefined;
  const emails = accounts.map((a) => a.email);
  const off = turnedOffMailboxes();
  const aliases = validAliasMailboxes(account, emails)
    .map((a) => a.address.toLowerCase())
    .filter((id) => !off.has(id));
  if (aliases.length === 0) return undefined;
  return { aliases, sendAs: (account.sendAs ?? []).map((a) => a.toLowerCase()) };
}

const accountsOf = Effect.fnUntraced(function* (id: string) {
  const owner = mailboxSession(id);
  const accounts = yield* attempt(listAccounts);
  yield* evaluate(owner.assertActive);
  return accounts;
});

export const restScope = (accountId: string) =>
  Effect.map(accountsOf(accountId), (accounts) =>
    restScopeOf(
      accounts.find((a) => a.id === accountId),
      accounts,
    ),
  );

export const resolveMailbox = (
  id: string,
): Effect.Effect<{ accountId: string; scope?: MailboxScope }, Error> =>
  Effect.map(accountsOf(id), (accounts) => {
    const account = accounts.find((a) => a.id === id);
    if (account) return { accountId: id, scope: restScopeOf(account, accounts) };
    const emails = accounts.map((a) => a.email);
    const parent = accounts.find((account) =>
      validAliasMailboxes(account, emails).some((alias) => alias.address.toLowerCase() === id),
    );
    return parent ? { accountId: parent.id, scope: aliasScopeOf(parent, id) } : { accountId: id };
  });
