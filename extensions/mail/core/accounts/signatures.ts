// Older Gmail grants lack gmail.settings.basic; keep signatures locally until the user grants it.

import * as Effect from "effect/Effect";
import { GMAIL_SETTINGS_PERMISSION, validAliasMailboxes } from "@otter/contracts";
import { captureMailActivity } from "../activity.ts";
import { refreshProfiles } from "@otter/runtime/connections/google-profile";
import { backendCache } from "@otter/runtime/cache";
import { attempt } from "@otter/runtime/effects";
import { serialBy } from "@otter/runtime/serial";
import { mailboxSession, type MailboxSession } from "@otter/runtime/connections/session";
import { broadcast } from "@otter/runtime/events";
import { logger } from "@otter/runtime/logger";
import { findProvider, isSignedIn } from "../providers/index.ts";
import { isSingleAddress } from "../outgoing.ts";
import {
  captureMailbox,
  editAccount,
  getAccount,
  grantsService,
  keepsSendAsOnDevice,
  listAccounts,
  updateAccount,
} from "@otter/runtime/connections/account-store";
import { parseAliasMailboxes } from "./alias-mailboxes.ts";
import { accountEdited } from "@otter/runtime/connections/linked-accounts";
import type { MailAccount } from "@otter/contracts/mail-model";

const signatureWrites = backendCache(() => serialBy<MailboxSession>());

export function saveSignature(
  account: MailAccount,
  html: string,
  assertActive = captureMailbox(account.id).assertActive,
) {
  return editSignature(account, html, assertActive, false);
}

function editSignature(
  account: MailAccount,
  html: string,
  assertActive: () => void,
  fromRefresh: boolean,
) {
  const session = mailboxSession(account.id);
  return Effect.runPromise(
    signatureWrites()(
      session,
      attempt(async () => {
        assertActive();
        session.assertActive();
        if (fromRefresh) {
          const current = await getAccount(account.id);
          assertActive();
          if (
            !current ||
            current.signature !== account.signature ||
            current.signatureInGmail !== account.signatureInGmail
          )
            return current ?? account;
        }
        return writeSignature(account, html, assertActive);
      }),
    ),
  );
}

async function writeSignature(
  account: MailAccount,
  html: string,
  assertActive: () => void,
): Promise<MailAccount> {
  assertActive();
  const signatures = findProvider(account)?.signatures;
  if (!signatures) {
    const updated = await updateAccount(account.id, { signature: html }, assertActive);
    assertActive();
    await accountEdited(updated, ["signature"]);
    assertActive();
    return updated;
  }
  try {
    const saved = await signatures.set(account.id, account.email, html);
    assertActive();
    return updateAccount(account.id, { signature: saved, signatureInGmail: true }, assertActive);
  } catch (err) {
    assertActive();
    if (!(err instanceof Error && err.message === GMAIL_SETTINGS_PERMISSION)) throw err;
    return updateAccount(account.id, { signature: html, signatureInGmail: false }, assertActive);
  }
}

async function refreshSignature(account: MailAccount, assertActive: () => void): Promise<boolean> {
  const signatures = findProvider(account)?.signatures;
  if (!signatures) return false;
  if (account.signatureInGmail === false) {
    return (
      (await editSignature(account, account.signature ?? "", assertActive, true))
        .signatureInGmail === true
    );
  }
  const inGmail = await signatures.get(account.id, account.email);
  assertActive();
  if (!account.signatureInGmail && !inGmail && account.signature) {
    const saved = await editSignature(account, account.signature, assertActive, true);
    return saved.signatureInGmail === true;
  }
  if (account.signatureInGmail && (account.signature ?? "") === inGmail) return false;
  return editAccount(
    account.id,
    (current) =>
      current.signature !== account.signature ||
      current.signatureInGmail !== account.signatureInGmail
        ? current
        : { ...current, signature: inGmail || undefined, signatureInGmail: true },
    assertActive,
  );
}

/**
 * The addresses an IMAP mailbox sends from besides its own, as entered in Settings: trimmed,
 * once each, never its own. The server must accept them (iCloud+ custom domains, aliases).
 */
export async function saveSendAs(
  account: MailAccount,
  entered: unknown[],
  assertActive = captureMailbox(account.id).assertActive,
): Promise<MailAccount> {
  assertActive();
  if (!keepsSendAsOnDevice(account))
    throw new Error(`${account.email}'s addresses come from its server.`);
  const seen = new Set([account.email.toLowerCase()]);
  const addresses: string[] = [];
  for (const entry of entered) {
    const address = typeof entry === "string" ? entry.trim() : "";
    // One bare address, as it goes in the From header and the SMTP envelope: no delimiters.
    if (!isSingleAddress(address)) {
      throw new Error(`${String(entry)} isn't an email address.`);
    }
    if (seen.has(address.toLowerCase())) continue;
    seen.add(address.toLowerCase());
    addresses.push(address);
  }
  // An address it no longer sends from is no longer a mailbox of its own.
  const kept = new Set(addresses.map((a) => a.toLowerCase()));
  const updated = await updateAccount(
    account.id,
    (current) => ({
      sendAs: addresses,
      aliasMailboxes: (current.aliasMailboxes ?? []).filter((alias) =>
        kept.has(alias.address.toLowerCase()),
      ),
    }),
    assertActive,
  );
  assertActive();
  await accountEdited(updated, ["sendAs", "aliasMailboxes"]);
  assertActive();
  return updated;
}

export async function saveAliasMailboxes(
  account: MailAccount,
  entered: unknown,
  assertActive = captureMailbox(account.id).assertActive,
): Promise<MailAccount> {
  assertActive();
  if (!keepsSendAsOnDevice(account))
    throw new Error(`${account.email}'s addresses can't be mailboxes of their own.`);
  // A stale entry (maybe from another device) is dropped, not refused: it would block every edit.
  const aliases = parseAliasMailboxes(entered);
  const updated = await updateAccount(
    account.id,
    (current, accounts) => ({
      aliasMailboxes: validAliasMailboxes(
        { ...current, aliasMailboxes: aliases },
        accounts.map((item) => item.email),
      ).map((alias) => ({
        ...alias,
        address: current.sendAs!.find(
          (address) => address.toLowerCase() === alias.address.toLowerCase(),
        )!,
      })),
    }),
    assertActive,
  );
  assertActive();
  await accountEdited(updated, ["aliasMailboxes"]);
  assertActive();
  return updated;
}

async function refreshSendAs(account: MailAccount, assertActive: () => void): Promise<boolean> {
  const read = findProvider(account)?.sendAs;
  if (!read) return false;
  const addresses = await read(account.id, account.email);
  assertActive();
  if ((account.sendAs ?? []).join() === addresses.join()) return false;
  return editAccount(
    account.id,
    (current) => (current.sendAs === account.sendAs ? { ...current, sendAs: addresses } : current),
    assertActive,
  );
}

export const refreshMailProfiles = (check?: () => void) =>
  refreshProfiles(check, captureMailActivity);

export async function refreshSignatures(check?: () => void): Promise<void> {
  check?.();
  const owner = captureMailbox();
  const accounts = await listAccounts();
  if (!owner.current()) return;
  const targets = accounts.map((account) => ({
    account,
    mailbox: captureMailActivity(account.id),
  }));
  let changed = false;
  for (const { account, mailbox } of targets) {
    if (!mailbox?.current() || !isSignedIn(account) || !grantsService(account, "mail")) continue;
    try {
      changed = (await refreshSignature(account, mailbox.assertActive)) || changed;
    } catch (err) {
      if (!mailbox.current()) continue;
      logger.info("signatures", `Couldn't read ${account.email}'s signature: ${String(err)}`);
    }
    if (!mailbox.current()) continue;
    try {
      changed = (await refreshSendAs(account, mailbox.assertActive)) || changed;
    } catch (err) {
      if (!mailbox.current()) continue;
      logger.info("signatures", `Couldn't read ${account.email}'s addresses: ${String(err)}`);
    }
  }
  if (changed && owner.current()) broadcast("gmail:accounts-changed");
}
