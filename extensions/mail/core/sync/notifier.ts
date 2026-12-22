import { evaluate } from "@otter/runtime/effects";
import { undisturbed } from "@otter/runtime/sql-client";
import * as FiberSet from "effect/FiberSet";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as Effect from "effect/Effect";
import { backendCache } from "@otter/runtime/cache";
/**
 * notifier.ts
 *
 * New-mail notifications and the unread badge (the Dock, or the browser tab).
 *
 * Notifications fire only for messages newly added by an incremental sync's
 * history feed (mail-sync calls notifyNewMail with them) — never for full
 * syncs, body backfills, or an account's first sync. The badge mirrors
 * total INBOX unread across the mailboxes that are on, after syncs, local
 * mutations, and turning a mailbox on or off.
 *
 * A sign-in code in the mail is shown in the notification, and on the Mac
 * offered to copy (its Copy & trash button: the mail goes once the code is used).
 */

import { aliasMailboxName, validAliasMailboxes, type AliasMailbox } from "@otter/contracts";
import type { NotificationsMode } from "@otter/contracts/settings";

import { findVerificationCode, mentionsVerificationCode } from "@otter/shared/verification-code";
import { logger } from "@otter/runtime/logger";
import { CurrentLane } from "@otter/runtime/connections/requests";
import { platform } from "@otter/runtime/platform";
import { providerFor } from "../providers/index.ts";
import { accountLabel, getAccount, listAccounts } from "@otter/runtime/connections/account-store";
import { aliasMailboxFor } from "../accounts/alias-mailboxes.ts";
import { mailAvailable, turnedOffMailboxes } from "../visibility.ts";
import { readSettings } from "@otter/runtime/preferences/settings-store";
import * as mailStore from "../storage/mail-store.ts";
import type { MailboxSession } from "@otter/runtime/connections/session";
import { bodyText } from "../text.ts";
import type { MailAccount, MessageSummary } from "@otter/contracts/mail-model";

const MAX_INDIVIDUAL_NOTIFICATIONS = 3;

/** Message-IDs notified lately: copies of one message arrive seconds apart, maybe in two syncs. */
const notified = backendCache(() => new Map<string, number>());
const NOTIFIED_MS = 15 * 60_000;

export function firstCopy(accountId: string, m: MessageSummary, now = Date.now()): boolean {
  for (const [key, at] of notified()) if (now - at > NOTIFIED_MS) notified().delete(key);
  if (!m.messageIdHeader) return true;
  const key = `${accountId}:${m.messageIdHeader}`;
  if (notified().has(key)) return false;
  notified().set(key, now);
  return true;
}

const codeIn = Effect.fnUntraced(function* (
  session: MailboxSession,
  m: MessageSummary,
): Effect.fn.Return<string | undefined, Error> {
  const { accountId } = session;
  let detail = yield* mailStore.getMessageDetail(accountId, m.id);
  if (!detail && mentionsVerificationCode(`${m.subject}\n${m.snippet}`)) {
    detail = yield* (yield* evaluate(() => providerFor(accountId)))
      .getMessage(accountId, m.id)
      .pipe(
        Effect.provideService(CurrentLane, "sync"),
        Effect.orElseSucceed(() => null),
      );
    if (detail) {
      const fetched = detail;
      yield* undisturbed(
        Effect.suspend(() =>
          session.current() ? mailStore.upsertMessageDetail(accountId, fetched) : Effect.void,
        ),
      );
    }
  }
  return findVerificationCode(m.subject, detail ? bodyText(detail) : m.snippet) ?? undefined;
});

function worthNotifying(
  account: MailAccount,
  added: MessageSummary[],
  lastSyncAt: number,
  mode: NotificationsMode,
): MessageSummary[] {
  const own = new Set([account.email, ...(account.sendAs ?? [])].map((a) => a.toLowerCase()));
  return added.filter(
    (m) =>
      m.date > lastSyncAt &&
      m.unread &&
      !own.has(m.fromEmail.toLowerCase()) &&
      (mode === "all" || m.labelIds.includes("INBOX")) &&
      firstCopy(account.id, m),
  );
}

function notifyOfAll(account: MailAccount, messages: MessageSummary[]): void {
  const newest = messages.reduce((a, b) => (b.date > a.date ? b : a));
  platform().notify({
    category: "mail",
    title: `Mail · ${accountLabel(account)}`,
    body: `${messages.length} new messages`,
    open: { accountId: account.id, messageId: newest.id },
  });
}

const notifyOfEach = Effect.fnUntraced(function* (
  session: MailboxSession,
  account: MailAccount,
  messages: MessageSummary[],
  aliases: AliasMailbox[],
): Effect.fn.Return<void, Error> {
  for (const m of messages) {
    const about = m.subject || m.snippet;
    const code = yield* codeIn(session, m);
    if (!session.current()) return;
    const alias = aliasMailboxFor(aliases, m);
    platform().notify({
      category: "mail",
      title: `Mail · ${alias ? aliasMailboxName(alias) : accountLabel(account)}`,
      subtitle: m.fromName || m.fromEmail,
      body: code && !about.includes(code) ? `${about}\nCode: ${code}` : about,
      open: {
        accountId: account.id,
        messageId: m.id,
        ...(alias ? { mailbox: alias.address.toLowerCase() } : {}),
      },
      code,
    });
  }
});

export const notifyNewMail = Effect.fnUntraced(function* (
  session: MailboxSession,
  added: MessageSummary[],
  prevLastSyncAt: number | null,
): Effect.fn.Return<void, Error> {
  const exit = yield* Effect.exit(
    Effect.gen(function* () {
      if (added.length === 0 || !session.current()) return;
      const { notificationsMode } = yield* readSettings;
      if (notificationsMode === "off" || !session.current()) return;
      const account = yield* getAccount(session.accountId);
      if (!account || !session.current()) return;
      const fresh = worthNotifying(account, added, prevLastSyncAt ?? 0, notificationsMode);
      if (fresh.length === 0) return;
      const off = turnedOffMailboxes();
      const addresses = (yield* listAccounts()).map((a) => a.email);
      const aliases = validAliasMailboxes(account, addresses).filter(
        (alias) => !off.has(alias.address.toLowerCase()),
      );
      if (!session.current()) return;
      if (fresh.length > MAX_INDIVIDUAL_NOTIFICATIONS) notifyOfAll(account, fresh);
      else yield* notifyOfEach(session, account, fresh, aliases);
    }),
  );
  if (Exit.isFailure(exit) && session.current())
    logger.failure("notifier", "notifyNewMail failed", Cause.squash(exit.cause));
});

export const updateDockBadge = () =>
  Effect.gen(function* () {
    const unread = mailAvailable() ? yield* mailStore.countInboxUnreadAll(turnedOffMailboxes()) : 0;
    platform().setUnreadCount(unread);
  }).pipe(
    undisturbed,
    Effect.catchCause((cause) =>
      Effect.sync(() => logger.failure("notifier", "badge update failed", Cause.squash(cause))),
    ),
  );
const badge = backendCache((): { refresh?: () => void } => ({}));
export const openBadge = Effect.gen(function* () {
  const run = yield* FiberSet.makeRuntime();
  const state = badge();
  state.refresh = () => run(updateDockBadge());
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      delete state.refresh;
    }),
  );
});
export const requestBadgeUpdate = () => badge().refresh?.();
