import {
  ACCOUNT_SERVICES,
  parseServices,
  grantsService as hasGrant,
  type AliasMailbox,
  type ImapSettings,
  type MailProviderKind,
  type ResourceKind,
} from "@otter/contracts";
import type { AliasPictures } from "@otter/contracts/relay";

import * as Effect from "effect/Effect";
import { captureBackend, backendCache } from "../cache.ts";
import { AccountChanged, captureAccount } from "../account-copy.ts";
import { getOtterUser } from "../identity/otter-account.ts";
import { attempt } from "../effects.ts";
import { serialBy } from "../serial.ts";
import { runCommit } from "../writes.ts";
import { mailboxSession, closeMailbox } from "./session.ts";
import { localState } from "../local-state.ts";
import type { MailAccount } from "@otter/contracts/mail-model";

/** Each account's provider (and IMAP server) as last read or written, for lookups by id that can't wait. */
const providerKinds = backendCache(() => new Map<string, MailProviderKind>());
const imapSettings = backendCache(() => new Map<string, ImapSettings>());
const sharedMailboxes = backendCache(() => new Map<string, MailAccount>());
export const sharedMailbox = (id: string) => sharedMailboxes().get(id);
export const sharedWith = (id: string) =>
  [...sharedMailboxes().values()].filter((a) => a.sharedVia === id);
const grantedServices = backendCache(() => new Map<string, ResourceKind[]>());

function rememberProviders(accounts: MailAccount[]) {
  providerKinds().clear();
  sharedMailboxes().clear();
  imapSettings().clear();
  grantedServices().clear();
  for (const account of accounts) {
    if (account.sharedVia) sharedMailboxes().set(account.id, account);
    providerKinds().set(account.id, account.provider ?? "gmail");
    if (account.imap) imapSettings().set(account.id, account.imap);
    if (account.services) grantedServices().set(account.id, account.services);
    else grantedServices().delete(account.id);
  }
  for (const { id, sharedVia } of sharedMailboxes().values()) {
    if (!accounts.some((a) => a.id === sharedVia && a.sharedMail && hasGrant(a, "mail")))
      grantedServices().set(id, []);
  }
}

/** Whether the account's sign-in was granted `service` (accounts that never chose: every one). */
export function grantsService(account: MailAccount | string, service: ResourceKind): boolean {
  if (typeof account !== "string" && account.sharedVia) return grantsService(account.id, service);
  return hasGrant(
    typeof account === "string"
      ? { provider: providerKindOf(account), services: grantedServices().get(account) }
      : account,
    service,
  );
}

/** Accounts whose sign-in has no mail: never synced or asked for mail, as a mailbox turned off. */
export const maillessAccounts = (): string[] =>
  [...grantedServices()].filter(([, services]) => !services.includes("mail")).map(([id]) => id);

export function providerKindOf(accountId: string): MailProviderKind {
  return providerKinds().get(accountId) ?? "gmail";
}

/** `mail:mailboxes` lists alias mailboxes' ids too. */
export function isAccountId(id: string): boolean {
  return providerKinds().has(id);
}

export function imapSettingsOf(accountId: string) {
  return imapSettings().get(accountId);
}

export function imapHostOf(accountId: string): string | null {
  return imapSettingsOf(accountId)?.imap.host ?? null;
}

/**
 * Whether the account's signature lives on the device (synced as a
 * preference) rather than on the server: Gmail keeps its own; Graph doesn't
 * expose Outlook's, and IMAP has none.
 */
export function keepsSignatureOnDevice(account: MailAccount): boolean {
  return (account.provider ?? "gmail") !== "gmail";
}

export function keepsSendAsOnDevice(account: MailAccount): boolean {
  return account.provider === "imap";
}

const accountsFile = localState<MailAccount[]>(
  "accounts.json",
  (value) => value ?? [],
  rememberProviders,
);

export function captureMailbox(accountId?: string) {
  const host = captureBackend();
  const copy = captureAccount();
  const user = getOtterUser();
  const mailbox = accountId ? mailboxSession(accountId) : undefined;
  const sameOwner = () => host() && copy() && getOtterUser() === user;
  return {
    current: () => sameOwner() && (!mailbox || mailbox.current()),
    assertActive() {
      if (!sameOwner()) throw new AccountChanged();
      mailbox?.assertActive();
    },
  };
}

// A provider can return an address other than the hint, or the picker might have had no hint.
export function captureAuthorization(hint?: string) {
  const owner = captureMailbox(hint?.toLowerCase());
  const mailboxes = new Map([...providerKinds().keys()].map((id) => [id, mailboxSession(id)]));
  return (id?: string) => {
    owner.assertActive();
    if (!id) return;
    const session = mailboxes.get(id) ?? mailboxSession(id);
    session.assertActive();
    mailboxes.set(id, session);
  };
}

const credentials = backendCache(() => serialBy<string>());
const changing = backendCache(() => new Set<string>());

export function isReconfiguringMailbox(id: string) {
  return changing().has(id);
}

export function assertMailboxActive(id: string) {
  if (isReconfiguringMailbox(id)) throw new Error("This mailbox is being reconfigured. Try again.");
}

export async function reconfigureMailbox<T>(id: string, work: () => Promise<T>) {
  const active = changing();
  assertMailboxActive(id);
  active.add(id);
  try {
    return await work();
  } finally {
    active.delete(id);
  }
}

// Keep device commits and removal in order. Never hold the slot while waiting for consent.
export function commitAuthorization<T>(
  accountId: string,
  assertActive: () => void,
  work: () => Promise<T>,
) {
  return runCommit(
    credentials()(
      accountId,
      attempt(async () => {
        assertActive();
        const result = await work();
        assertActive();
        return result;
      }),
    ),
  );
}

function change<T>(edit: (accounts: MailAccount[]) => T, assertActive: () => void): Promise<T> {
  return runCommit(
    accountsFile.modify((current) => {
      const accounts = [...current];
      const changed = edit(accounts);
      return [
        changed,
        accounts.every((account, i) => current[i] === account) && current.length === accounts.length
          ? current
          : accounts,
      ];
    }, assertActive),
  );
}

export const listAccounts = () => Effect.runPromise(accountsFile.read);

export const listSignIns = async () =>
  (await listAccounts()).filter((account) => !account.sharedVia);

export type OAuthProfile = Pick<MailAccount, "email" | "name" | "picture">;

export async function saveGoogleProfile(profile: OAuthProfile, assertActive: () => void) {
  return change((accounts) => {
    const index = accounts.findIndex((account) => account.id === profile.email);
    const existing = accounts[index];
    if (existing?.provider && existing.provider !== "gmail") {
      throw new Error(`${profile.email} is already added.`);
    }
    const account = { ...existing, ...profile, id: profile.email };
    if (index >= 0) accounts[index] = account;
    else accounts.push(account);
    return account;
  }, assertActive);
}

export async function addAccount(
  account: MailAccount,
  assertActive = captureMailbox(account.id).assertActive,
): Promise<void> {
  await change((accounts) => {
    const exists = accounts.findIndex((a) => a.id === account.id);
    if (exists >= 0 && (account.sharedVia || accounts[exists].sharedVia))
      throw new Error(`${account.email} is already added.`);
    if (exists >= 0) {
      accounts[exists] = account;
    } else {
      accounts.push(account);
    }
  }, assertActive);
}

export async function removeAccount(
  accountId: string,
  assertActive = captureMailbox(accountId).assertActive,
): Promise<void> {
  await change((accounts) => {
    const index = accounts.findIndex((a) => a.id === accountId);
    if (index >= 0) accounts.splice(index, 1);
  }, assertActive);
  assertActive();
  await closeMailbox(accountId);
}

/** Rewrites the account as `edit` makes it, in its turn; whether that changed it. */
export async function editAccount(
  accountId: string,
  edit: (account: MailAccount) => MailAccount,
  assertActive = captureMailbox(accountId).assertActive,
): Promise<boolean> {
  return change((accounts) => {
    const index = accounts.findIndex((a) => a.id === accountId);
    if (index < 0) return false;
    const next = edit(accounts[index]);
    if (JSON.stringify(next) === JSON.stringify(accounts[index])) return false;
    accounts[index] = next;
    return true;
  }, assertActive);
}

export async function getAccount(accountId: string): Promise<MailAccount | null> {
  const accounts = await listAccounts();
  return accounts.find((a) => a.id === accountId) ?? null;
}

/**
 * What a sign-in asks for: the services chosen, with those the account (signing in again)
 * already has, so allowing one never drops another. None chosen: what it has. Undefined: all.
 */
export async function servicesToAsk(
  email: string | undefined,
  chosen: unknown,
): Promise<ResourceKind[] | undefined> {
  const existing = email ? await getAccount(email.toLowerCase()) : null;
  const asked = parseServices(chosen);
  if (!asked) return existing?.services;
  if (existing && !existing.services) return undefined;
  const services = ACCOUNT_SERVICES.filter(
    (s) => asked.includes(s) || existing?.services?.includes(s),
  );
  return services.length === ACCOUNT_SERVICES.length ? undefined : services;
}

/**
 * Records what the account's new sign-in was granted: what its consent said (`granted`), else
 * what it asked for. Every service is stored as none chosen.
 */
export function grantedAccount(
  account: MailAccount,
  asked?: ResourceKind[],
  granted?: ResourceKind[],
) {
  const services = granted ?? asked;
  const all = !services || ACCOUNT_SERVICES.every((s) => services.includes(s));

  const next = { ...account, services };
  if (all) delete next.services;
  return next;
}

export async function setGrantedServices(
  accountId: string,
  asked: ResourceKind[] | undefined,
  granted?: ResourceKind[],
  assertActive = captureMailbox(accountId).assertActive,
): Promise<MailAccount> {
  return change((accounts) => {
    const index = accounts.findIndex((a) => a.id === accountId);
    if (index < 0) throw new Error(`Account not found: ${accountId}`);
    const account = grantedAccount(accounts[index], asked, granted);
    accounts[index] = account;
    return account;
  }, assertActive);
}

type AccountPatch = {
  name?: string;
  picture?: string;
  displayName?: string;
  color?: string;
  customPicture?: string;
  signature?: string;
  signatureInGmail?: boolean;
  sendAs?: string[];
  aliasMailboxes?: AliasMailbox[];
  aliasPictures?: AliasPictures;
};

export async function updateAccount(
  accountId: string,
  changes:
    | AccountPatch
    | ((current: MailAccount, accounts: readonly MailAccount[]) => AccountPatch),
  assertActive = captureMailbox(accountId).assertActive,
): Promise<MailAccount> {
  return change((accounts) => {
    const index = accounts.findIndex((a) => a.id === accountId);
    if (index < 0) {
      throw new Error(`Account not found: ${accountId}`);
    }
    const current = accounts[index];
    const patch = typeof changes === "function" ? changes(current, accounts) : changes;
    const updated: MailAccount = {
      ...current,
      name: patch.name || current.name,
      picture: patch.picture !== undefined ? patch.picture || undefined : current.picture,
      displayName:
        patch.displayName !== undefined ? patch.displayName || undefined : current.displayName,
      color: patch.color !== undefined ? patch.color || undefined : current.color,
      customPicture:
        patch.customPicture !== undefined
          ? patch.customPicture || undefined
          : current.customPicture,
      signature: patch.signature !== undefined ? patch.signature || undefined : current.signature,
      signatureInGmail: patch.signatureInGmail ?? current.signatureInGmail,
      sendAs: patch.sendAs !== undefined ? patch.sendAs : current.sendAs,
      aliasMailboxes:
        patch.aliasMailboxes !== undefined
          ? patch.aliasMailboxes.length > 0
            ? patch.aliasMailboxes
            : undefined
          : current.aliasMailboxes,
      aliasPictures:
        patch.aliasPictures !== undefined
          ? Object.keys(patch.aliasPictures).length > 0
            ? patch.aliasPictures
            : undefined
          : current.aliasPictures,
    };
    accounts[index] = updated;
    return updated;
  }, assertActive);
}

export function accountLabel(account: MailAccount): string {
  return account.displayName?.trim() || account.name || account.email;
}
