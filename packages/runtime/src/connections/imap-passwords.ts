import { imapMailboxKey, type ImapSettings } from "@otter/contracts";
import type { MailAccount } from "@otter/contracts/mail-model";
import { backendCache, captureBackend } from "../cache.ts";
import { broadcast } from "../events.ts";
import { logger } from "../logger.ts";
import { platform } from "../platform.ts";
import { mailboxSession, type MailboxSession } from "./session.ts";
import {
  addAccount,
  captureMailbox,
  commitAuthorization,
  getAccount,
  imapSettingsOf,
  isReconfiguringMailbox,
  listAccounts,
  removeAccount,
} from "./account-store.ts";

type Credential = { password: string; settings?: ImapSettings; session: MailboxSession };
const passwords = backendCache(() => new Map<string, Credential>());

// The iPhone notification extension reads the same raw value from the keychain.
const secretName = (accountId: string) => `imap-password:${accountId}`;

export async function loadImapPasswords(): Promise<void> {
  const active = captureBackend();
  const { secrets } = platform();
  const cache = passwords();
  const accounts = await listAccounts();
  if (!active()) return;
  for (const account of accounts) {
    if (account.provider !== "imap") continue;
    const { id, imap } = account;
    const session = mailboxSession(id);
    const before = cache.get(id);
    const check = () => {
      session.assertActive();
      if (imapSettingsOf(id) !== imap) throw new Error("The mailbox settings changed.");
    };
    const password = await commitAuthorization(id, check, () => secrets.get(secretName(id))).catch(
      () => null,
    );
    if (!active()) return;
    if (!session.current() || imapSettingsOf(id) !== imap || cache.get(id) !== before) continue;
    if (password) cache.set(id, { password, settings: imap, session });
    else cache.delete(id);
  }
}

export function getImapPassword(accountId: string, expected?: ImapSettings): string | null {
  if (isReconfiguringMailbox(accountId)) return null;
  const stored = passwords().get(accountId);
  if (!stored?.session.current() || stored.settings !== imapSettingsOf(accountId)) return null;
  if (expected && expected !== stored.settings) return null;
  return stored.password;
}

export function hasImapPassword(accountId: string): boolean {
  return getImapPassword(accountId) !== null;
}

async function writePassword(accountId: string, password: string, assertActive: () => void) {
  const { secrets } = platform();
  const cache = passwords();
  const session = mailboxSession(accountId);
  const settings = imapSettingsOf(accountId);
  const key = secretName(accountId);
  const previous = await secrets.get(key);
  assertActive();
  if (settings !== imapSettingsOf(accountId)) throw new Error("The mailbox settings changed.");
  try {
    await secrets.set(key, password);
    assertActive();
    if (settings !== imapSettingsOf(accountId)) throw new Error("The mailbox settings changed.");
    cache.set(accountId, { password, settings, session });
  } catch (error) {
    if (session.current()) {
      if (previous && settings === imapSettingsOf(accountId)) await secrets.set(key, previous);
      else await secrets.delete(key);
    }
    throw error;
  }
}

export function setImapPassword(
  accountId: string,
  password: string,
  assertActive = captureMailbox(accountId).assertActive,
) {
  return commitAuthorization(accountId, assertActive, () =>
    writePassword(accountId, password, assertActive),
  );
}

export function retireImapSession(id: string, close: () => Promise<void>) {
  const cache = passwords();
  const prior = cache.get(id);
  const keep = prior?.session.current() && prior.settings === imapSettingsOf(id);
  const closing = close();
  if (prior && keep) cache.set(id, { ...prior, session: mailboxSession(id) });
  return closing;
}

// Called inside the mailbox authorization slot, including any account switch.
export async function saveImapLogin(
  requested: MailAccount,
  password: string,
  expected: ImapSettings | undefined,
  assertActive: () => void,
) {
  const { id } = requested;
  const previous = await getAccount(id);
  assertActive();
  if (previous && previous.provider !== "imap")
    throw new Error(`${requested.email} is already added.`);
  if (previous?.imap !== expected) throw new Error("The mailbox settings changed.");
  const account = {
    ...requested,
    ...previous,
    email: requested.email,
    name: requested.name,
    imap: requested.imap,
    sharedFolders:
      previous?.imap &&
      requested.imap &&
      imapMailboxKey(previous.imap) === imapMailboxKey(requested.imap)
        ? previous.sharedFolders
        : undefined,
  };
  const { secrets } = platform();
  const cache = passwords();
  const session = mailboxSession(id);
  const key = secretName(id);
  const prior = cache.get(id);
  const oldPassword = await secrets.get(key);
  assertActive();
  // Never leave either password paired with the other server, even on a failed file write.
  cache.delete(id);
  let saved = false;
  try {
    await secrets.delete(key);
    assertActive();
    await addAccount(account, assertActive);
    saved = true;
    assertActive();
    await writePassword(id, password, assertActive);
    return account;
  } catch (error) {
    if (!session.current()) throw error;
    if (saved && (await getAccount(id)) === account && session.current()) {
      if (previous) await addAccount(previous, session.assertActive);
      else await removeAccount(id, session.assertActive);
    }
    if (session.current() && imapSettingsOf(id) === previous?.imap) {
      if (oldPassword) await secrets.set(key, oldPassword);
      if (prior && session.current()) cache.set(id, prior);
    }
    throw error;
  }
}

export async function deleteImapPassword(accountId: string) {
  passwords().delete(accountId);
  await platform().secrets.delete(secretName(accountId));
}

/**
 * Stops using `password` until the user enters one again (gmail:signInImap):
 * the mailbox reads as signed out, so sync and IDLE stop and the UI asks for
 * it. For a password the server refused, whose retries would get the account
 * locked or the relay's addresses banned. The stored copy stays, so a refusal
 * that was the server's hiccup heals on the next launch (one more try).
 */
export function setAsideImapPassword(accountId: string, password: string, why: string): void {
  if (getImapPassword(accountId) !== password) return;
  passwords().delete(accountId);
  logger.warn("imap", `Not using ${accountId}'s password until it's entered again: ${why}`);
  broadcast("gmail:accounts-changed");
}
