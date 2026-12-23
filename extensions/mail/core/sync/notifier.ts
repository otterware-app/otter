import * as Clock from "effect/Clock";
import { evaluate } from "@otter/runtime/effects";
import { undisturbed } from "@otter/runtime/sql-client";
import * as FiberSet from "effect/FiberSet";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as Effect from "effect/Effect";
import { backendState } from "@otter/runtime/scope";

import { aliasMailboxName, validAliasMailboxes, type AliasMailbox } from "@otter/contracts";
import type { NotificationsMode } from "@otter/contracts/settings";

import { findVerificationCode, mentionsVerificationCode } from "@otter/shared/verification-code";
import { logger } from "@otter/runtime/logger";
import { CurrentLane } from "@otter/runtime/connections/requests";
import { Notifications } from "@otter/runtime/services";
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

const notified = backendState(() => new Map<string, number>());
const NOTIFIED_MS = 15 * 60_000;

export function firstCopy(accountId: string, m: MessageSummary, now: number): boolean {
  for (const [key, at] of notified.current())
    if (now - at > NOTIFIED_MS) notified.current().delete(key);
  if (!m.messageIdHeader) return true;
  const key = `${accountId}:${m.messageIdHeader}`;
  if (notified.current().has(key)) return false;
  notified.current().set(key, now);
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
  now: number,
): MessageSummary[] {
  const own = new Set([account.email, ...(account.sendAs ?? [])].map((a) => a.toLowerCase()));
  return added.filter(
    (m) =>
      m.date > lastSyncAt &&
      m.unread &&
      !own.has(m.fromEmail.toLowerCase()) &&
      (mode === "all" || m.labelIds.includes("INBOX")) &&
      firstCopy(account.id, m, now),
  );
}

const notifyOfAll = Effect.fnUntraced(function* (account: MailAccount, messages: MessageSummary[]) {
  const newest = messages.reduce((a, b) => (b.date > a.date ? b : a));
  yield* (yield* Notifications).notify({
    category: "mail",
    title: `Mail · ${accountLabel(account)}`,
    body: `${messages.length} new messages`,
    open: { accountId: account.id, messageId: newest.id },
  });
});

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
    yield* (yield* Notifications).notify({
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
      const fresh = worthNotifying(
        account,
        added,
        prevLastSyncAt ?? 0,
        notificationsMode,
        yield* Clock.currentTimeMillis,
      );
      if (fresh.length === 0) return;
      const off = turnedOffMailboxes();
      const addresses = (yield* listAccounts()).map((a) => a.email);
      const aliases = validAliasMailboxes(account, addresses).filter(
        (alias) => !off.has(alias.address.toLowerCase()),
      );
      if (!session.current()) return;
      if (fresh.length > MAX_INDIVIDUAL_NOTIFICATIONS) yield* notifyOfAll(account, fresh);
      else yield* notifyOfEach(session, account, fresh, aliases);
    }),
  );
  if (Exit.isFailure(exit) && session.current())
    logger.failure("notifier", "notifyNewMail failed", Cause.squash(exit.cause));
});

export const updateDockBadge = () =>
  Effect.gen(function* () {
    const unread = mailAvailable() ? yield* mailStore.countInboxUnreadAll(turnedOffMailboxes()) : 0;
    yield* (yield* Notifications).setUnreadCount(unread);
  }).pipe(
    undisturbed,
    Effect.catchCause((cause) =>
      Effect.sync(() => logger.failure("notifier", "badge update failed", Cause.squash(cause))),
    ),
  );
const badge = backendState((): { refresh?: () => void } => ({}));
export const openBadge = Effect.gen(function* () {
  const run = yield* FiberSet.makeRuntime();
  const state = yield* badge;
  state.refresh = () => run(updateDockBadge());
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      delete state.refresh;
    }),
  );
});
export const requestBadgeUpdate = () => badge.current().refresh?.();
