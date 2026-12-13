import { useEffect, useMemo, useState } from "react";
import {
  aliasMailboxesOf,
  aliasMailboxLook,
  type AliasMailboxEntry,
} from "@otter/extension-mail/client/alias-mailboxes";
import { getAccountDisplayName } from "@otter/client/account-style";
import {
  customMailboxLook,
  customMailboxMembers,
  type CustomMember,
  parseCustomMailboxes,
  type CustomMailbox,
} from "@otter/extension-mail/client/custom-mailboxes";
import { grantsService } from "@otter/extension-mail/client/capabilities";
import { useAccounts } from "@otter/extension-mail/client/hooks";
import type { MailAccount } from "@otter/extension-mail/client/types";
import { setSyncedPreference, type SyncedKey } from "@otter/client/preferences";

/**
 * Accounts by address, alias and custom mailboxes by id, in the sidebar's order. One not in
 * `order` yet follows the tab before it in the default order (the custom mailboxes, then each
 * account followed by its alias mailboxes), so a new alias mailbox starts beside its parent and
 * a new custom mailbox at the top.
 */
export type MailboxArrangement = {
  order: string[];
  off: string[];
};

export type MailboxTab =
  | { id: string; account: MailAccount; alias?: AliasMailboxEntry; custom?: undefined }
  | {
      id: string;
      custom: CustomMailbox;
      /** The mailboxes turned on that feed it. */
      members: CustomMember[];
      account?: undefined;
      alias?: undefined;
    };

const KEY = "mail:mailboxes";
/** Apart from `mail:mailboxes`, which the iPhone app writes back with only `order` and `off`. */
const CUSTOM_KEY = "mail:custom-mailboxes";
/** Parents, lower-cased, whose tab leaves out their alias mailboxes' mail. */
const APART_KEY = "mail:alias-mail-apart";
const CHANGE_EVENT = "otter:mailboxes-change";

function readJson<T>(key: SyncedKey, parse: (value: unknown) => T): T {
  try {
    return parse(JSON.parse(localStorage.getItem(key) ?? "null"));
  } catch {
    return parse(null);
  }
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

const readArrangement = () =>
  readJson(KEY, (value): MailboxArrangement => {
    const { order, off } = (value ?? {}) as Partial<Record<keyof MailboxArrangement, unknown>>;
    return { order: strings(order), off: strings(off) };
  });

const readCustom = () => readJson(CUSTOM_KEY, parseCustomMailboxes);

const readApart = () => readJson(APART_KEY, strings);

function write(key: SyncedKey, value: unknown): void {
  setSyncedPreference(key, JSON.stringify(value));
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function useStored<T>(key: SyncedKey, read: () => T): T {
  const [value, setValue] = useState(read);
  useEffect(() => {
    const update = () => setValue(read());
    const onStorage = (e: StorageEvent) => {
      if (e.key === key) update();
    };
    window.addEventListener(CHANGE_EVENT, update);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(CHANGE_EVENT, update);
      window.removeEventListener("storage", onStorage);
    };
  }, [key, read]);
  return value;
}

export function setMailboxArrangement(next: MailboxArrangement): void {
  write(KEY, next);
}

export function useMailboxArrangement(): MailboxArrangement {
  return useStored(KEY, readArrangement);
}

export const getCustomMailboxes = readCustom;

export function useCustomMailboxes(): CustomMailbox[] {
  return useStored(CUSTOM_KEY, readCustom);
}

/** Whether `parent`'s tab shows its alias mailboxes' mail too (the default). */
export function useAliasMailInParent(parent: MailAccount): [boolean, (on: boolean) => void] {
  const apart = useStored(APART_KEY, readApart);
  const key = parent.email.toLowerCase();
  return [
    !apart.includes(key),
    (on) => write(APART_KEY, on ? apart.filter((k) => k !== key) : [...apart, key]),
  ];
}

function arrangeBy<T>(items: T[], keyOf: (item: T) => string, { order }: MailboxArrangement): T[] {
  const rank = (item: T) => {
    const i = order.indexOf(keyOf(item));
    return i === -1 ? order.length : i;
  };
  return items
    .map((item, added) => ({ item, added }))
    .sort((x, y) => rank(x.item) - rank(y.item) || x.added - y.added)
    .map((x) => x.item);
}

/** How a tab is drawn: its picture, initial and color. */
export const tabLook = (tab: MailboxTab): MailAccount =>
  tab.custom
    ? customMailboxLook(tab.custom)
    : tab.alias
      ? aliasMailboxLook(tab.alias)
      : tab.account;

export const tabName = (tab: MailboxTab): string =>
  tab.custom ? tab.custom.name : (tab.alias?.name ?? getAccountDisplayName(tab.account));

export function tabDetail(tab: MailboxTab): string | undefined {
  if (tab.custom) {
    if (tab.custom.mailboxes === "all") return "Every mailbox";
    return tab.members.length === 1 ? "1 mailbox" : `${tab.members.length} mailboxes`;
  }
  return tab.alias ? `in ${getAccountDisplayName(tab.account)}` : undefined;
}

/** Which of a message's own addresses the reader names the mailbox of: see `ownMailboxes`. */
export type MailboxLabels = "all" | "aliases";

/**
 * The name of the mailbox each of `accountId`'s addresses lands in (its own, its alias
 * mailboxes'), by lower-cased address; with `"aliases"`, only its alias mailboxes'.
 */
export function ownMailboxes(
  allAccounts: MailAccount[],
  accountId: string,
  which: MailboxLabels,
): Map<string, string> {
  const account = allAccounts.find((a) => a.id === accountId);
  if (!account) return new Map();
  const aliases = aliasMailboxesOf(account, allAccounts).map(
    (alias) => [alias.id, alias.name] as const,
  );
  return new Map(
    which === "aliases"
      ? aliases
      : [[account.email.toLowerCase(), getAccountDisplayName(account)], ...aliases],
  );
}

export const arrangementKey = (tab: MailboxTab): string =>
  tab.custom ? tab.custom.id : (tab.alias?.id ?? tab.account.email);

/** `accounts`: all of them, turned off too; those signed in without mail have no mailbox. */
export function arrangeMailboxes(
  allAccounts: MailAccount[],
  arrangement: MailboxArrangement,
  customs: CustomMailbox[] = [],
): MailboxTab[] {
  const accounts = allAccounts.filter((a) => grantsService(a, "mail"));
  const on = accounts.filter((a) => !arrangement.off.includes(a.email));
  const onAliases = on.flatMap((account) =>
    aliasMailboxesOf(account, accounts).filter((alias) => !arrangement.off.includes(alias.id)),
  );
  const byDefault: MailboxTab[] = [
    ...customs.map((custom) => ({
      id: custom.id,
      custom,
      members: customMailboxMembers(custom, on, onAliases),
    })),
    ...arrangeBy(accounts, (a) => a.email, arrangement).flatMap((account) => [
      { id: account.id, account },
      ...arrangeBy(aliasMailboxesOf(account, accounts), (a) => a.id, arrangement).map((alias) => ({
        id: alias.id,
        account,
        alias,
      })),
    ]),
  ];
  let previous = -1;
  return byDefault
    .map((tab, i) => {
      const at = arrangement.order.indexOf(arrangementKey(tab));
      if (at !== -1) previous = at;
      return { tab, rank: previous, i };
    })
    .sort((x, y) => x.rank - y.rank || x.i - y.i)
    .map((x) => x.tab);
}

/** Puts `key` before or after `target`; the tabs turned off keep their places. */
export function moveMailbox(
  accounts: MailAccount[],
  arrangement: MailboxArrangement,
  customs: CustomMailbox[],
  key: string,
  target: string,
  after: boolean,
): MailboxArrangement {
  const order = arrangeMailboxes(accounts, arrangement, customs)
    .map(arrangementKey)
    .filter((k) => k !== key);
  order.splice(order.indexOf(target) + (after ? 1 : 0), 0, key);
  return { ...arrangement, order };
}

/** Adds `mailbox`, or changes the one with its id. */
export function saveCustomMailbox(mailbox: CustomMailbox): void {
  const customs = readCustom();
  write(
    CUSTOM_KEY,
    customs.some((c) => c.id === mailbox.id)
      ? customs.map((c) => (c.id === mailbox.id ? mailbox : c))
      : [...customs, mailbox],
  );
}

/** Turns one mailbox on or off (by its arrangement key: an account's address, an alias's or custom's id). */
export function setMailboxOn(key: string, on: boolean): void {
  const arrangement = readArrangement();
  const off = arrangement.off.filter((k) => k !== key);
  setMailboxArrangement({ ...arrangement, off: on ? off : [...off, key] });
}

export function deleteCustomMailbox(id: string): void {
  write(
    CUSTOM_KEY,
    readCustom().filter((c) => c.id !== id),
  );
  const { order, off } = readArrangement();
  setMailboxArrangement({ order: order.filter((k) => k !== id), off: off.filter((k) => k !== id) });
}

export function useMailboxes(): {
  accounts: MailAccount[];
  tabs: MailboxTab[];
  aliases: AliasMailboxEntry[];
  isLoading: boolean;
  /** Tab ids: puts `id` before or after `target`. */
  move: (id: string, target: string, after: boolean) => void;
} {
  const query = useAccounts();
  const arrangement = useMailboxArrangement();
  const customs = useCustomMailboxes();
  // Kept while nothing changes, so a custom mailbox's lists keep their identity.
  const all = useMemo(
    () => arrangeMailboxes(query.data ?? [], arrangement, customs),
    [query.data, arrangement, customs],
  );
  const tabs = useMemo(
    () =>
      all.filter((tab) =>
        tab.custom
          ? !arrangement.off.includes(tab.custom.id)
          : !arrangement.off.includes(tab.account.email) &&
            !(tab.alias && arrangement.off.includes(tab.alias.id)),
      ),
    [all, arrangement.off],
  );
  const keyOf = (id: string) => {
    const tab = all.find((t) => t.id === id);
    return tab ? arrangementKey(tab) : id;
  };
  const accounts = useMemo(
    () => tabs.flatMap((tab) => (tab.account && !tab.alias ? [tab.account] : [])),
    [tabs],
  );
  const aliases = useMemo(() => tabs.flatMap((tab) => (tab.alias ? [tab.alias] : [])), [tabs]);
  return {
    accounts,
    tabs,
    aliases,
    isLoading: query.isLoading,
    move: (id, target, after) =>
      setMailboxArrangement(
        moveMailbox(query.data ?? [], arrangement, customs, keyOf(id), keyOf(target), after),
      ),
  };
}
