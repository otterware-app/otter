import * as Clock from "effect/Clock";
import { syncReason } from "@otter/runtime/connections/provider-failure";
import { isNotFound, ProviderTimedOut } from "@otter/contracts/failures";
import { undisturbed } from "@otter/runtime/sql-client";
import type { MessageDetail } from "@otter/contracts/mail-model";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";

import { evaluate } from "@otter/runtime/effects";
import { logger } from "@otter/runtime/logger";
import { providerFor } from "./providers/index.ts";
import type { MailProvider, Opened } from "./providers/provider.ts";
import { CurrentLane } from "@otter/runtime/connections/requests";
import { mailboxState, type MailboxSession } from "@otter/runtime/connections/session";
import { readFor, mailActivity } from "./activity.ts";
import * as mailStore from "./storage/mail-store.ts";
import { forgetMessage } from "./sync/mail-sync.ts";

const OPEN_TIMEOUT_MS = 30_000;
const SLOW_MS = 5_000;

type Pending = { prefetch: boolean; fiber: Fiber.Fiber<MessageDetail | null, Error> };
const reads = mailboxState(() => new Map<string, Pending>());

export const openMessage = Effect.fn("Mail.openMessage")(function* (
  accountId: string,
  messageId: string,
  options?: { prefetch?: boolean },
) {
  const session = mailActivity(accountId);
  const provider = yield* evaluate(() => providerFor(accountId));
  const id = provider.currentMessageId?.(accountId, messageId) ?? messageId;
  const cached = yield* readFor(session, mailStore.getMessageDetail(accountId, id));
  if (cached) return cached;
  const prefetch = options?.prefetch === true;
  if (prefetch && provider.kind === "imap") return null;

  const pending = reads(session);
  let request = pending.get(id);
  if (!request || (request.prefetch && !prefetch)) {
    request?.fiber.interruptUnsafe();
    const fiber = yield* Effect.forkIn(download(session, provider, id, prefetch), session.scope, {
      startImmediately: true,
    });
    request = { prefetch, fiber };
    pending.set(id, request);
    fiber.addObserver(() => {
      if (pending.get(id)?.fiber === fiber) pending.delete(id);
    });
  }
  const exit = yield* Fiber.await(request.fiber);
  if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)) return null;
  return yield* exit;
});

const download = Effect.fn("Mail.downloadMessage")(function* (
  session: MailboxSession,
  provider: MailProvider,
  messageId: string,
  prefetch: boolean,
) {
  const { accountId } = session;
  const request = prefetch
    ? Effect.provideService(provider.getMessage(accountId, messageId), CurrentLane, "prefetch")
    : explicitRead(provider, accountId, messageId);
  const result = yield* Effect.result(request);
  return yield* undisturbed(
    Effect.gen(function* () {
      if (!session.current()) return null;
      if (result._tag === "Failure") {
        if (!isNotFound(result.failure)) return yield* Effect.fail(result.failure);
        yield* forgetMessage(
          accountId,
          provider.currentMessageId?.(accountId, messageId) ?? messageId,
        );
        return null;
      }
      yield* mailStore.upsertMessageDetail(accountId, result.success);
      return result.success;
    }),
  );
});

const explicitRead = Effect.fn("Mail.explicitRead")(function* (
  provider: MailProvider,
  accountId: string,
  messageId: string,
) {
  const clock = yield* Clock.Clock;
  const startedAt = yield* clock.currentTimeMillis;
  const steps: { [step in Parameters<Opened["mark"]>[0]]?: number } = {};
  const opened: Opened = {
    mark: (step) => void (steps[step] ??= clock.currentTimeMillisUnsafe() - startedAt),
  };
  const result = yield* provider.getMessage(accountId, messageId, opened).pipe(
    Effect.timeoutOrElse({
      duration: OPEN_TIMEOUT_MS,
      orElse: () => Effect.fail(new ProviderTimedOut({ message: "The request timed out." })),
    }),
    Effect.result,
  );
  const ms = (yield* clock.currentTimeMillis) - startedAt;
  const outcome =
    result._tag === "Success"
      ? "ok"
      : result.failure._tag === "ProviderTimedOut"
        ? "timedOut"
        : (syncReason(result.failure) ?? "failed");
  if ((outcome !== "ok" && outcome !== "notFound") || ms > SLOW_MS) {
    logger.info("mail", `opening a message: ${outcome}`, { provider: provider.kind, ms, steps });
  }
  return result._tag === "Success" ? result.success : yield* Effect.fail(result.failure);
});
