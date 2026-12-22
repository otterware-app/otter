import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { attempt, evaluate, type Operations } from "@otter/runtime/effects";
import type { MailOperations } from "@otter/contracts/mail-operations";
import type { MailboxSession } from "@otter/runtime/connections/session";
import { findProvider, providerFor } from "../providers/index.ts";
import type { MailProvider } from "../providers/provider.ts";
import { providerKindOf } from "@otter/runtime/connections/account-store";
import { mailEnabled } from "../visibility.ts";
import { mailActivity } from "../activity.ts";
import { openMessage } from "../open-message.ts";
import * as mailStore from "../storage/mail-store.ts";
import * as mailSync from "../sync/mail-sync.ts";
import { updateDockBadge } from "../sync/notifier.ts";
import { asString, assertMailbox, assertString, requiredMailbox, requiredString } from "./input.ts";

type CachedThread = ReturnType<typeof mailStore.getThreadMessages>;
type OpenThread = {
  accountId: string;
  threadId: string;
  alias: string | undefined;
  cached: CachedThread;
  provider: MailProvider;
  session: MailboxSession;
  counted: boolean;
};

const cachedThread = (accountId: string, threadId: string, alias?: string): CachedThread =>
  providerKindOf(accountId) === "imap"
    ? mailStore.getThreadForReading(accountId, threadId, alias)
    : mailStore.getThreadMessages(accountId, threadId);

const syncNow = (accountId: string) =>
  mailSync.syncAccount(accountId, { force: true, trigger: "push" });

const keepCached = Effect.fn("Mail.keepCachedThread")(function* (
  thread: OpenThread,
  failure: Error,
) {
  if (!thread.cached.length) return yield* Effect.fail(failure);
  syncNow(thread.accountId);
  return thread.cached;
});

const fetchThread = Effect.fn("Mail.fetchThread")(function* (
  thread: OpenThread,
  fetch: NonNullable<MailProvider["getThread"]>,
) {
  const { accountId, threadId, alias, provider, session, counted } = thread;
  const response = yield* Effect.result(attempt(() => fetch(accountId, threadId)));
  if (!session.current()) return [];
  if (Result.isFailure(response)) {
    if (provider.errorKind(response.failure) === "notFound") return [];
    return yield* keepCached(thread, response.failure);
  }
  const details = response.success;
  if (details === null) return [];
  if (details.length > 0) {
    mailStore.upsertMessageDetails(accountId, details, { counted });
    updateDockBadge();
    syncNow(accountId);
  }
  return cachedThread(accountId, threadId, alias);
});

const fetchMessageOfThread = Effect.fn("Mail.fetchMessageOfThread")(function* (
  thread: OpenThread,
  messageId: string,
) {
  const { accountId, threadId, alias, provider, session, counted } = thread;
  const response = yield* Effect.result(attempt(() => provider.getMessage(accountId, messageId)));
  if (!session.current()) return [];
  if (Result.isFailure(response) && provider.errorKind(response.failure) !== "notFound")
    return yield* keepCached(thread, response.failure);
  const detail = Result.isSuccess(response) ? response.success : null;
  if (!detail) {
    mailSync.forgetMessage(accountId, messageId);
    return cachedThread(accountId, threadId, alias);
  }
  mailStore.upsertMessageDetail(accountId, detail, { counted });
  updateDockBadge();
  syncNow(accountId);
  const itsOwnThread = cachedThread(accountId, detail.threadId || detail.id, alias);
  return itsOwnThread.length > 0 ? itsOwnThread : cachedThread(accountId, threadId, alias);
});

export const reading = {
  getCachedMessages: (p) =>
    evaluate(() => {
      const items = Array.isArray(p?.items)
        ? (p.items as Array<{ accountId?: unknown; messageId?: unknown; threadId?: unknown }>)
        : [];
      const alias = asString(p?.alias)?.toLowerCase();
      const messages: Array<{
        accountId: string;
        messageId: string;
        detail: NonNullable<ReturnType<typeof mailStore.getMessageDetail>>;
      }> = [];
      const threads: Array<{
        accountId: string;
        threadId: string;
        messages: CachedThread;
      }> = [];
      const seenThreads = new Set<string>();
      for (const item of items.slice(0, 20)) {
        if (typeof item.accountId !== "string" || typeof item.messageId !== "string") continue;
        if (!mailEnabled(item.accountId)) continue;
        const detail = mailStore.getMessageDetail(item.accountId, item.messageId);
        if (detail) {
          messages.push({ accountId: item.accountId, messageId: item.messageId, detail });
        }
        const tid =
          typeof item.threadId === "string" && item.threadId ? item.threadId : item.messageId;
        const tkey = `${item.accountId}:${tid}`;
        if (!seenThreads.has(tkey)) {
          seenThreads.add(tkey);
          const thread = cachedThread(item.accountId, tid, alias);
          if (thread.length > 0) {
            threads.push({ accountId: item.accountId, threadId: tid, messages: thread });
          }
        }
      }
      return { messages, threads };
    }),

  getMessage: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const messageId = yield* requiredString(p?.messageId, "messageId");
      return yield* openMessage(accountId, messageId, { prefetch: p?.prefetch === true });
    }),

  getCachedLabelIds: (p) =>
    evaluate(() => {
      const accountId = assertMailbox(p?.accountId);
      const messageId = assertString(p?.messageId, "messageId");
      const current =
        findProvider(accountId)?.currentMessageId?.(accountId, messageId) ?? messageId;
      const labels = mailStore.getMessageLabelIds(accountId, current);
      if (labels) return labels;
      if (
        mailStore.wasMessageDeleted(accountId, current) ||
        (current !== messageId && mailStore.wasMessageDeleted(accountId, messageId))
      ) {
        return [];
      }
      return null;
    }),

  getWebLink: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const threadId = yield* requiredString(p?.threadId, "threadId");
      const messageId = yield* requiredString(p?.messageId, "messageId");
      return (
        (yield* attempt(async () =>
          providerFor(accountId).webLink?.(accountId, threadId, messageId),
        )) ?? null
      );
    }),

  getThread: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const threadId = yield* requiredString(p?.threadId, "threadId");
      const alias = asString(p?.alias)?.toLowerCase();
      const cached = cachedThread(accountId, threadId, alias);
      if (p?.hydrate !== true) return cached;

      const provider = yield* evaluate(() => providerFor(accountId));
      const fullThread = p?.fullThread === true;
      const messageId = asString(p?.messageId);
      const incomplete =
        cached.length === 0 ||
        (messageId !== undefined && !cached.some((message) => message.id === messageId));
      if (!incomplete && !(fullThread && provider.getThread)) {
        if (fullThread) syncNow(accountId);
        return cached;
      }

      const thread: OpenThread = {
        accountId,
        threadId,
        alias,
        cached,
        provider,
        session: mailActivity(accountId),
        counted: mailStore.getSyncState(accountId).fullSyncDone,
      };
      if (provider.getThread) return yield* fetchThread(thread, provider.getThread.bind(provider));
      if (messageId) return yield* fetchMessageOfThread(thread, messageId);
      syncNow(accountId);
      return cached;
    }),
} satisfies Partial<Operations<MailOperations>>;
