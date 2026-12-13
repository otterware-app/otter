import * as Effect from "effect/Effect";
import { attempt, evaluate, type Operations } from "@otter/runtime/effects";
import type { MailOperations } from "@otter/contracts/mail-operations";
import { findProvider, providerFor } from "../providers/index.ts";
import { providerKindOf } from "@otter/runtime/connections/account-store";
import { mailEnabled } from "../visibility.ts";
import { mailActivity } from "../activity.ts";
import { openMessage } from "../open-message.ts";
import * as mailStore from "../storage/mail-store.ts";
import * as mailSync from "../sync/mail-sync.ts";
import { updateDockBadge } from "../sync/notifier.ts";
import { asString, assertMailbox, assertString, requiredMailbox, requiredString } from "./input.ts";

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
        messages: ReturnType<typeof mailStore.getThreadMessages>;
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
          const thread =
            providerKindOf(item.accountId) === "imap"
              ? mailStore.getThreadForReading(item.accountId, tid, alias)
              : mailStore.getThreadMessages(item.accountId, tid);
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
      const hydrate = p?.hydrate === true;
      const fullThread = p?.fullThread === true;
      const messageId = asString(p?.messageId);
      const readCached = (tid = threadId) =>
        providerKindOf(accountId) === "imap"
          ? mailStore.getThreadForReading(accountId, tid, alias)
          : mailStore.getThreadMessages(accountId, tid);

      const cached = readCached();
      const provider = hydrate ? yield* evaluate(() => providerFor(accountId)) : null;
      const needsHydrate =
        hydrate &&
        (cached.length === 0 ||
          (messageId !== undefined && !cached.some((m) => m.id === messageId)) ||
          (fullThread && Boolean(provider?.getThread)));
      if (!needsHydrate || !provider) {
        if (hydrate && fullThread && provider && !provider.getThread) {
          mailSync.syncAccount(accountId, { force: true, trigger: "push" });
        }
        return cached;
      }

      const session = mailActivity(accountId);
      const counted = mailStore.getSyncState(accountId).fullSyncDone;
      const fetchThread = provider.getThread?.bind(provider);
      if (fetchThread) {
        const response = yield* Effect.result(attempt(() => fetchThread(accountId, threadId)));
        if (!session.current()) return [];
        if (response._tag === "Failure") {
          if (provider.errorKind(response.failure) === "notFound") return [];
          if (!cached.length) return yield* Effect.fail(response.failure);
          mailSync.syncAccount(accountId, { force: true, trigger: "push" });
          return cached;
        }
        const details = response.success;
        if (details === null) return [];
        if (details.length > 0) {
          mailStore.upsertMessageDetails(accountId, details, { counted });
          updateDockBadge();
          mailSync.syncAccount(accountId, { force: true, trigger: "push" });
        }
        return readCached();
      }

      if (messageId) {
        const response = yield* Effect.result(
          attempt(() => provider.getMessage(accountId, messageId)),
        );
        if (!session.current()) return [];
        if (response._tag === "Failure" && provider.errorKind(response.failure) !== "notFound") {
          if (!cached.length) return yield* Effect.fail(response.failure);
          mailSync.syncAccount(accountId, { force: true, trigger: "push" });
          return cached;
        }
        if (response._tag === "Failure" || !response.success) {
          mailSync.forgetMessage(accountId, messageId);
          return readCached();
        }
        const detail = response.success;
        mailStore.upsertMessageDetail(accountId, detail, { counted });
        updateDockBadge();
        mailSync.syncAccount(accountId, { force: true, trigger: "push" });
        const targetThread = detail.threadId || detail.id;
        const resolved = targetThread !== threadId ? readCached(targetThread) : readCached();
        return resolved.length > 0 ? resolved : readCached();
      }

      mailSync.syncAccount(accountId, { force: true, trigger: "push" });
      return cached;
    }),
} satisfies Partial<Operations<MailOperations>>;
