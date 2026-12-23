import { isNotFound } from "@otter/contracts/failures";
import { undisturbed } from "@otter/runtime/sql-client";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { evaluate, type Operations } from "@otter/runtime/effects";
import type { MailOperations } from "@otter/contracts/mail-operations";
import type { MailboxSession } from "@otter/runtime/connections/session";
import { findProvider, providerFor } from "../providers/index.ts";
import type { MailProvider } from "../providers/provider.ts";
import { providerKindOf } from "@otter/runtime/connections/account-store";
import { mailEnabled } from "../visibility.ts";
import { readFor, mailActivity } from "../activity.ts";
import { openMessage } from "../open-message.ts";
import * as mailStore from "../storage/mail-store.ts";
import * as mailSync from "../sync/mail-sync.ts";
import { updateDockBadge } from "../sync/notifier.ts";
import { asString, requiredMailbox, requiredString } from "./input.ts";

type CachedThread = Effect.Success<ReturnType<typeof mailStore.getThreadMessages>>;
type OpenThread = {
  accountId: string;
  threadId: string;
  alias: string | undefined;
  cached: CachedThread;
  provider: MailProvider;
  session: MailboxSession;
  counted: boolean;
};

const cachedThread = Effect.fnUntraced(function* (
  accountId: string,
  threadId: string,
  alias?: string,
) {
  return providerKindOf(accountId) === "imap"
    ? yield* mailStore.getThreadForReading(accountId, threadId, alias)
    : yield* mailStore.getThreadMessages(accountId, threadId);
});

const syncNow = (accountId: string) =>
  mailSync.syncAccount(accountId, { force: true, trigger: "push" });

const keepCached = Effect.fn("Mail.keepCachedThread")(function* (
  thread: OpenThread,
  failure: Error,
) {
  if (!thread.cached.length) return yield* Effect.fail(failure);
  yield* syncNow(thread.accountId);
  return thread.cached;
});

const fetchThread = Effect.fn("Mail.fetchThread")(function* (
  thread: OpenThread,
  fetch: NonNullable<MailProvider["getThread"]>,
) {
  const { accountId, threadId, alias, session, counted } = thread;
  const response = yield* Effect.result(fetch(accountId, threadId));
  if (!session.current()) return [];
  if (Result.isFailure(response)) {
    if (isNotFound(response.failure)) return [];
    return yield* keepCached(thread, response.failure);
  }
  const details = response.success;
  if (details.length > 0) {
    yield* undisturbed(
      Effect.andThen(
        evaluate(session.assertActive),
        mailStore.upsertMessageDetails(accountId, details, { counted }),
      ),
    );
    yield* updateDockBadge();
    yield* syncNow(accountId);
  }
  return yield* readFor(session, cachedThread(accountId, threadId, alias));
});

const fetchMessageOfThread = Effect.fn("Mail.fetchMessageOfThread")(function* (
  thread: OpenThread,
  messageId: string,
) {
  const { accountId, threadId, alias, provider, session, counted } = thread;
  const response = yield* Effect.result(provider.getMessage(accountId, messageId));
  if (!session.current()) return [];
  if (Result.isFailure(response) && !isNotFound(response.failure))
    return yield* keepCached(thread, response.failure);
  const detail = Result.isSuccess(response) ? response.success : null;
  if (!detail) {
    yield* undisturbed(
      Effect.andThen(evaluate(session.assertActive), mailSync.forgetMessage(accountId, messageId)),
    );
    return yield* readFor(session, cachedThread(accountId, threadId, alias));
  }
  yield* undisturbed(
    Effect.andThen(
      evaluate(session.assertActive),
      mailStore.upsertMessageDetail(accountId, detail, { counted }),
    ),
  );
  yield* updateDockBadge();
  yield* syncNow(accountId);
  const itsOwnThread = yield* readFor(
    session,
    cachedThread(accountId, detail.threadId || detail.id, alias),
  );
  return itsOwnThread.length > 0
    ? itsOwnThread
    : yield* readFor(session, cachedThread(accountId, threadId, alias));
});

export const reading = {
  getCachedMessages: (p) =>
    undisturbed(
      Effect.gen(function* () {
        const items = Array.isArray(p?.items)
          ? (p.items as Array<{ accountId?: unknown; messageId?: unknown; threadId?: unknown }>)
          : [];
        const alias = asString(p?.alias)?.toLowerCase();
        const messages: Array<{
          accountId: string;
          messageId: string;
          detail: NonNullable<Effect.Success<ReturnType<typeof mailStore.getMessageDetail>>>;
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
          const detail = yield* mailStore.getMessageDetail(item.accountId, item.messageId);
          if (detail) {
            messages.push({ accountId: item.accountId, messageId: item.messageId, detail });
          }
          const tid =
            typeof item.threadId === "string" && item.threadId ? item.threadId : item.messageId;
          const tkey = `${item.accountId}:${tid}`;
          if (!seenThreads.has(tkey)) {
            seenThreads.add(tkey);
            const thread = yield* cachedThread(item.accountId, tid, alias);
            if (thread.length > 0) {
              threads.push({ accountId: item.accountId, threadId: tid, messages: thread });
            }
          }
        }
        return { messages, threads };
      }),
    ),

  getMessage: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const messageId = yield* requiredString(p?.messageId, "messageId");
      return yield* openMessage(accountId, messageId, { prefetch: p?.prefetch === true });
    }),

  getCachedLabelIds: (p) =>
    undisturbed(
      Effect.gen(function* () {
        const accountId = yield* requiredMailbox(p?.accountId);
        const messageId = yield* requiredString(p?.messageId, "messageId");
        const current =
          findProvider(accountId)?.currentMessageId?.(accountId, messageId) ?? messageId;
        const labels = yield* mailStore.getMessageLabelIds(accountId, current);
        if (labels) return labels;
        if (
          mailStore.wasMessageDeleted(accountId, current) ||
          (current !== messageId && mailStore.wasMessageDeleted(accountId, messageId))
        ) {
          return [];
        }
        return null;
      }),
    ),

  getWebLink: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const threadId = yield* requiredString(p?.threadId, "threadId");
      const messageId = yield* requiredString(p?.messageId, "messageId");
      const { webLink } = yield* evaluate(() => providerFor(accountId));
      return webLink ? yield* webLink(accountId, threadId, messageId) : null;
    }),

  getThread: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const threadId = yield* requiredString(p?.threadId, "threadId");
      const alias = asString(p?.alias)?.toLowerCase();
      const session = mailActivity(accountId);
      const cached = yield* readFor(session, cachedThread(accountId, threadId, alias));
      if (p?.hydrate !== true) return cached;

      const provider = yield* evaluate(() => providerFor(accountId));
      const fullThread = p?.fullThread === true;
      const messageId = asString(p?.messageId);
      const incomplete =
        cached.length === 0 ||
        (messageId !== undefined && !cached.some((message) => message.id === messageId));
      if (!incomplete && !(fullThread && provider.getThread)) {
        if (fullThread) yield* syncNow(accountId);
        return cached;
      }

      const thread: OpenThread = {
        accountId,
        threadId,
        alias,
        cached,
        provider,
        session,
        counted: (yield* readFor(session, mailStore.getSyncState(accountId))).fullSyncDone,
      };
      if (provider.getThread) return yield* fetchThread(thread, provider.getThread.bind(provider));
      if (messageId) return yield* fetchMessageOfThread(thread, messageId);
      yield* syncNow(accountId);
      return cached;
    }),
} satisfies Partial<Operations<MailOperations>>;
