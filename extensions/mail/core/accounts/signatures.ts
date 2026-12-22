// Older Gmail grants lack gmail.settings.basic; keep signatures locally until the user grants it.

import * as Effect from "effect/Effect";
import { validAliasMailboxes } from "@otter/contracts";
import { captureMailActivity } from "../activity.ts";
import { refreshProfiles } from "@otter/runtime/connections/google-profile";
import { backendCache } from "@otter/runtime/cache";
import { attempt, evaluate } from "@otter/runtime/effects";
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

export const saveSignature = (
  account: MailAccount,
  html: string,
  assertActive = captureMailbox(account.id).assertActive,
) => editSignature(account, html, assertActive, false);

const editSignature = (
  account: MailAccount,
  html: string,
  assertActive: () => void,
  fromRefresh: boolean,
) => {
  const session = mailboxSession(account.id);
  return signatureWrites()(
    session,
    Effect.gen(function* () {
      yield* evaluate(() => {
        assertActive();
        session.assertActive();
      });
      if (fromRefresh) {
        const current = yield* attempt(() => getAccount(account.id));
        yield* evaluate(assertActive);
        if (
          !current ||
          current.signature !== account.signature ||
          current.signatureInGmail !== account.signatureInGmail
        )
          return current ?? account;
      }
      return yield* writeSignature(account, html, assertActive);
    }),
  );
};

const writeSignature = Effect.fnUntraced(function* (
  account: MailAccount,
  html: string,
  assertActive: () => void,
) {
  const signatures = findProvider(account)?.signatures;
  if (!signatures) {
    const updated = yield* attempt(() =>
      updateAccount(account.id, { signature: html }, assertActive),
    );
    yield* evaluate(assertActive);
    yield* attempt(() => accountEdited(updated, ["signature"]));
    yield* evaluate(assertActive);
    return updated;
  }
  const saved = yield* signatures.set(account.id, account.email, html).pipe(
    Effect.map((signature) => ({ signature, signatureInGmail: true })),
    Effect.catchTag("SignatureNotAllowed", () =>
      Effect.succeed({ signature: html, signatureInGmail: false }),
    ),
  );
  yield* evaluate(assertActive);
  return yield* attempt(() => updateAccount(account.id, saved, assertActive));
}, Effect.uninterruptible);

const refreshSignature = Effect.fnUntraced(function* (
  account: MailAccount,
  assertActive: () => void,
) {
  const signatures = findProvider(account)?.signatures;
  if (!signatures) return false;
  if (account.signatureInGmail === false) {
    const saved = yield* editSignature(account, account.signature ?? "", assertActive, true);
    return saved.signatureInGmail === true;
  }
  const inGmail = yield* signatures.get(account.id, account.email);
  yield* evaluate(assertActive);
  if (!account.signatureInGmail && !inGmail && account.signature) {
    const saved = yield* editSignature(account, account.signature, assertActive, true);
    return saved.signatureInGmail === true;
  }
  if (account.signatureInGmail && (account.signature ?? "") === inGmail) return false;
  return yield* attempt(() =>
    editAccount(
      account.id,
      (current) =>
        current.signature !== account.signature ||
        current.signatureInGmail !== account.signatureInGmail
          ? current
          : { ...current, signature: inGmail || undefined, signatureInGmail: true },
      assertActive,
    ),
  );
});

/**
 * The addresses an IMAP mailbox sends from besides its own, as entered in Settings: trimmed,
 * once each, never its own. The server must accept them (iCloud+ custom domains, aliases).
 */
export const saveSendAs = Effect.fnUntraced(function* (
  account: MailAccount,
  entered: unknown[],
  assertActive = captureMailbox(account.id).assertActive,
) {
  yield* evaluate(assertActive);
  if (!keepsSendAsOnDevice(account))
    return yield* Effect.fail(new Error(`${account.email}'s addresses come from its server.`));
  const seen = new Set([account.email.toLowerCase()]);
  const addresses: string[] = [];
  for (const entry of entered) {
    const address = typeof entry === "string" ? entry.trim() : "";
    // One bare address, as it goes in the From header and the SMTP envelope: no delimiters.
    if (!isSingleAddress(address))
      return yield* Effect.fail(new Error(`${String(entry)} isn't an email address.`));
    if (seen.has(address.toLowerCase())) continue;
    seen.add(address.toLowerCase());
    addresses.push(address);
  }
  // An address it no longer sends from is no longer a mailbox of its own.
  const kept = new Set(addresses.map((a) => a.toLowerCase()));
  const updated = yield* attempt(() =>
    updateAccount(
      account.id,
      (current) => ({
        sendAs: addresses,
        aliasMailboxes: (current.aliasMailboxes ?? []).filter((alias) =>
          kept.has(alias.address.toLowerCase()),
        ),
      }),
      assertActive,
    ),
  );
  yield* evaluate(assertActive);
  yield* attempt(() => accountEdited(updated, ["sendAs", "aliasMailboxes"]));
  yield* evaluate(assertActive);
  return updated;
}, Effect.uninterruptible);

export const saveAliasMailboxes = Effect.fnUntraced(function* (
  account: MailAccount,
  entered: unknown,
  assertActive = captureMailbox(account.id).assertActive,
) {
  yield* evaluate(assertActive);
  if (!keepsSendAsOnDevice(account))
    return yield* Effect.fail(
      new Error(`${account.email}'s addresses can't be mailboxes of their own.`),
    );
  // A stale entry (maybe from another device) is dropped, not refused: it would block every edit.
  const aliases = parseAliasMailboxes(entered);
  const updated = yield* attempt(() =>
    updateAccount(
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
    ),
  );
  yield* evaluate(assertActive);
  yield* attempt(() => accountEdited(updated, ["aliasMailboxes"]));
  yield* evaluate(assertActive);
  return updated;
}, Effect.uninterruptible);

const refreshSendAs = Effect.fnUntraced(function* (account: MailAccount, assertActive: () => void) {
  const read = findProvider(account)?.sendAs;
  if (!read) return false;
  const addresses = yield* read(account.id, account.email);
  yield* evaluate(assertActive);
  if ((account.sendAs ?? []).join() === addresses.join()) return false;
  return yield* attempt(() =>
    editAccount(
      account.id,
      (current) =>
        current.sendAs === account.sendAs ? { ...current, sendAs: addresses } : current,
      assertActive,
    ),
  );
});

export const refreshMailProfiles = (check?: () => void) =>
  attempt(() => refreshProfiles(check, captureMailActivity));

export const refreshSignatures = Effect.fn("Mail.refreshSignatures")(function* (
  check?: () => void,
) {
  if (check) yield* evaluate(check);
  const owner = captureMailbox();
  const accounts = yield* attempt(listAccounts);
  if (!owner.current()) return;
  const targets = accounts.map((account) => ({
    account,
    mailbox: captureMailActivity(account.id),
  }));
  let changed = false;
  for (const { account, mailbox } of targets) {
    if (!mailbox?.current() || !isSignedIn(account) || !grantsService(account, "mail")) continue;
    const orUnchanged = (what: string, read: Effect.Effect<boolean, Error>) =>
      Effect.catch(read, (error) =>
        Effect.sync(() => {
          if (mailbox.current())
            logger.info("signatures", `Couldn't read ${account.email}'s ${what}: ${error}`);
          return false;
        }),
      );
    const signature = refreshSignature(account, mailbox.assertActive);
    changed = (yield* orUnchanged("signature", signature)) || changed;
    if (!mailbox.current()) continue;
    const sendAs = refreshSendAs(account, mailbox.assertActive);
    changed = (yield* orUnchanged("addresses", sendAs)) || changed;
  }
  if (changed && owner.current()) broadcast("gmail:accounts-changed");
});
