import * as Data from "effect/Data";
import * as Predicate from "effect/Predicate";
import * as S from "effect/Schema";
import { isNotFound } from "@otter/contracts/failures";
import { undisturbed } from "@otter/runtime/sql-client";
import type { MailOperations, SendMessageParams } from "@otter/contracts/mail-operations";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import { sha256Hex } from "@otter/shared/bytes";
import { asError, evaluate, type Operations } from "@otter/runtime/effects";
import { broadcast } from "@otter/runtime/events";
import { logger, UserError } from "@otter/runtime/logger";
import { withinBudget } from "@otter/runtime/writes";
import { cacheSent, sendNew } from "../delivery.ts";
import { getAccount } from "@otter/runtime/connections/account-store";
import { providerFor } from "../providers/index.ts";
import {
  SendUncertain,
  type MailProvider,
  type OutgoingMail,
  type SubmissionContext,
} from "../providers/provider.ts";
import { claimDelivery, type Delivery, type DeliveryClaim } from "../storage/delivery-receipts.ts";
import * as store from "../storage/mail-store.ts";
import { futureTime, holdForReview, scheduleSend } from "../sync/mail-schedule.ts";
import { deleteComposerDraft, finalDraft, replyHeaders } from "./composer-draft.ts";
import {
  draftFingerprint,
  draftSession,
  mirrorDraft,
  type DraftSession,
} from "./draft-sessions.ts";
import { asString, assertMailbox, assertString, parseAttachments } from "./input.ts";

type Envelope = {
  accountId: string;
  session: DraftSession;
  mail: OutgoingMail;
  provider: MailProvider;
  expectRevision?: string;
};

type Submission = Envelope & {
  claim?: DeliveryClaim;
  fingerprint?: string;
  context?: SubmissionContext;
};

function envelope(p: SendMessageParams): Envelope {
  const accountId = assertMailbox(p?.accountId);
  return {
    accountId,
    provider: providerFor(accountId),
    session: draftSession(accountId, asString(p.sessionKey), asString(p.draftId)),
    expectRevision: asString(p.expectRevision),
    mail: {
      from: asString(p.from),
      to: assertString(p.to, "to"),
      cc: asString(p.cc),
      bcc: asString(p.bcc),
      subject: asString(p.subject) ?? "",
      body: asString(p.body) ?? "",
      bodyHtml: asString(p.bodyHtml),
      threadId: asString(p.threadId),
      attachments: parseAttachments(p.attachments),
    },
  };
}

const review = (
  { accountId, mail, session, claim }: Submission,
  draftId?: string,
  serverId?: string,
) =>
  Effect.gen(function* () {
    // Keep the provider id even if saving the review fails.
    if (draftId && claim) {
      yield* undisturbed(
        Effect.suspend(() => (session.owner.current() ? claim.linkDraft(draftId) : Effect.void)),
      ).pipe(
        Effect.catch((error) =>
          Effect.sync(() => logger.failure("mail", "Could not record the provider draft", error)),
        ),
      );
    }
    yield* undisturbed(
      Effect.suspend(() =>
        session.owner.current() ? holdForReview(accountId, mail, draftId, serverId) : Effect.void,
      ),
    );
  }).pipe(
    Effect.catch((error) =>
      Effect.sync(() => logger.failure("mail", "Could not keep a send for review", error)),
    ),
    Effect.as({ status: "uncertain" } as const),
  );

const discardDraft = (session: DraftSession, expectRevision?: string) =>
  deleteComposerDraft(session, expectRevision).pipe(
    Effect.catch((error) =>
      Effect.sync(() => {
        if (session.owner.current())
          logger.info("mail", "Could not remove a sent draft", { error: error.message });
      }),
    ),
  );

const schedule = Effect.fn("Mail.schedule")(function* (
  message: Submission,
  time: number,
  draft?: string,
) {
  const { accountId, mail, session } = message;
  const scheduled = yield* Effect.result(
    scheduleSend(accountId, mail, time, draft, message.context),
  );
  if (Result.isFailure(scheduled)) {
    const error = scheduled.failure;
    if (error._tag === "ScheduledOnServer")
      return yield* review(message, error.serverId, error.serverId);
    if (error._tag === "SendUncertain") {
      const serverId = message.provider.cancelScheduledSend ? (error.draftId ?? draft) : undefined;
      return yield* review(
        message,
        error.draftId ?? serverId ?? draft ?? session.draftId,
        serverId,
      );
    }
    return yield* Effect.fail(error);
  }
  if (scheduled.success && draft) session.forget(draft);
  else yield* discardDraft(session, message.expectRevision);
  return { status: "scheduled" } as const;
});

class DeliveryFailed extends Data.TaggedError("DeliveryFailed")<{
  cause: Error;
  savedToDrafts: boolean;
}> {}

const isDeliveryFailed = (error: Error): error is DeliveryFailed =>
  Predicate.isTagged(error, "DeliveryFailed");

const deliver = Effect.fn("Mail.deliver")(function* (message: Submission, draft?: string) {
  const { accountId, provider, mail, session } = message;
  const { owner } = session;
  let gone = false;
  const send = Effect.gen(function* () {
    if (draft) {
      const revision = session.saved(draft)?.messageId ?? message.expectRevision;
      const context = message.context ?? (revision ? { expectRevision: revision } : undefined);
      const sent = yield* Effect.result(
        context
          ? provider.sendDraft(accountId, draft, mail, context)
          : provider.sendDraft(accountId, draft, mail),
      );
      if (Result.isSuccess(sent)) {
        const previous = session.saved(draft)?.messageId;
        session.forget(draft);
        if (
          !message.context &&
          owner.current() &&
          previous &&
          previous !== sent.success.messageId
        ) {
          yield* undisturbed(
            Effect.suspend(() =>
              owner.current() ? store.deleteMessage(accountId, previous) : Effect.void,
            ),
          ).pipe(Effect.ignore);
        }
        return sent.success;
      }
      const error = sent.failure;
      if (!owner.current() || message.context || message.expectRevision || !isNotFound(error))
        return yield* Effect.fail(error);
      // A refused send and a confirmed missing draft are both required before sending directly.
      const version = yield* provider
        .getDraftVersion(accountId, draft)
        .pipe(Effect.catch(() => Effect.fail(error)));
      if (version !== null) return yield* Effect.fail(error);
      gone = true;
    }
    yield* evaluate(owner.assertActive);
    const sent = yield* sendNew(provider, accountId, mail, message.context);
    if (!gone && owner.current()) yield* discardDraft(session);
    return sent;
  });

  const result = yield* Effect.result(send);
  if (Result.isFailure(result)) {
    const error = result.failure;
    const existing = gone ? undefined : (draft ?? session.draftId);
    if (S.is(SendUncertain)(error)) return yield* review(message, error.draftId ?? existing);
    if (!owner.current() || (draft && Predicate.isTagged(error, "UserError")))
      return yield* Effect.fail(error);
    if (draft && !gone)
      return yield* Effect.fail(new DeliveryFailed({ cause: error, savedToDrafts: true }));
    const saved = yield* Effect.result(
      provider.saveDraft(accountId, { ...mail, draftId: existing }),
    );
    if (Result.isSuccess(saved) && owner.current() && message.fingerprint) {
      const draft = saved.success;
      session.remember(draft.draftId, message.fingerprint, draft.messageId, draft.revision);
      yield* mirrorDraft(owner, draft, mail);
    }
    return yield* Effect.fail(
      new DeliveryFailed({ cause: error, savedToDrafts: Result.isSuccess(saved) }),
    );
  }

  const { messageId } = result.success;
  return { status: "sent", messageId } as const;
});

function lateDelivery({ accountId, mail, session }: Envelope, exit: Exit.Exit<Delivery, Error>) {
  if (!session.owner.current()) return;
  const subject = mail.subject;
  if (Exit.isSuccess(exit)) {
    if (exit.value.status !== "scheduled")
      broadcast("gmail:delivery", { accountId, subject, ...exit.value });
    return;
  }
  const error = asError(Cause.squash(exit.cause));
  broadcast("gmail:delivery", {
    accountId,
    subject,
    status: "failed",
    reason: isDeliveryFailed(error) ? error.cause.message : error.message,
    savedToDrafts: isDeliveryFailed(error) && error.savedToDrafts,
  });
}

const sendPrepared = Effect.fn("Mail.sendPrepared")(function* (
  message: Submission,
  replyTo?: string,
  time?: number,
) {
  const { accountId, provider, session, fingerprint, claim } = message;
  const { owner } = session;
  if (time !== undefined) {
    yield* evaluate(() => futureTime(time));
    if (!(yield* getAccount(accountId)))
      return yield* Effect.fail(new Error("Mailbox no longer exists."));
    yield* evaluate(owner.assertActive);
  }
  if (replyTo) {
    const headers = yield* replyHeaders(accountId, replyTo);
    message.mail = { ...message.mail, ...headers };
  }
  const source = session.draftId;
  if (message.expectRevision && !source)
    return yield* Effect.fail(
      new UserError(
        "This draft is no longer available. Check Sent and Drafts before trying again.",
      ),
    );
  let draft = source;
  if (!message.context) {
    if (source && message.expectRevision) {
      const version = yield* provider.getDraftVersion(accountId, source);
      yield* evaluate(owner.assertActive);
      if (version !== message.expectRevision)
        return yield* Effect.fail(
          new UserError("This draft changed or was removed. Review it before sending again."),
        );
    }
    draft =
      fingerprint && (time === undefined || provider.scheduleSend)
        ? yield* finalDraft(session, message.mail, fingerprint, message.expectRevision)
        : undefined;
  }
  yield* evaluate(owner.assertActive);
  if (draft && claim) yield* claim.linkDraft(draft);
  return time === undefined
    ? yield* deliver(message, draft)
    : yield* schedule(message, time, draft);
});

const submit = Effect.fn("Mail.submit")(function* (
  message: Envelope,
  replyTo?: string,
  time?: number,
) {
  const { accountId, provider, mail, session } = message;
  const { owner, key, draftId } = session;
  const submission: Submission = { ...message };
  if (key || draftId || provider.getDraftRevision) {
    const fingerprint = yield* draftFingerprint(mail);
    const digest = yield* sha256Hex(JSON.stringify([fingerprint, mail.threadId, replyTo, time]));
    const claim = yield* undisturbed(
      Effect.andThen(
        evaluate(owner.assertActive),
        claimDelivery(accountId, key, draftId, digest, message.expectRevision),
      ),
    );
    if ("prior" in claim) return claim.prior;
    if (provider.getDraftRevision)
      submission.context = {
        expectRevision: message.expectRevision,
        savedRevision: session.savedRevision,
        linkDraft: claim.linkDraft,
      };
    submission.claim = claim;
    submission.fingerprint = fingerprint;
  }

  const result = yield* Effect.result(sendPrepared(submission, replyTo, time));
  const { claim } = submission;
  if (claim) {
    yield* undisturbed(
      Effect.suspend(() =>
        owner.current()
          ? claim.finish(Result.isSuccess(result) ? result.success : undefined)
          : Effect.void,
      ),
    ).pipe(
      Effect.catch((error) =>
        Effect.sync(() => logger.failure("mail", "Could not record delivery", error)),
      ),
    );
  }
  if (Result.isFailure(result)) return yield* Effect.fail(result.failure);
  if (owner.current() && result.success.status === "sent")
    yield* cacheSent(provider, owner, result.success.messageId);
  return result.success;
});

const sendMessage = Effect.fn("Mail.sendMessage")(function* (params: SendMessageParams) {
  const message = yield* evaluate(() => envelope(params));
  const work = message.session.run(
    submit(message, asString(params.replyToMessageId), params.scheduledAt),
  );
  if (params.scheduledAt !== undefined) return yield* Effect.uninterruptible(work);
  const outcome = yield* withinBudget(work, (exit) => lateDelivery(message, exit)).pipe(
    Effect.mapError((error) => (isDeliveryFailed(error) ? error.cause : error)),
  );
  return Option.getOrElse(outcome, () => ({ status: "pending" }) as const);
});

export const delivery: Pick<Operations<MailOperations>, "sendMessage" | "scheduleMessage"> = {
  sendMessage,
  scheduleMessage: (params) =>
    evaluate(() => futureTime(params?.scheduledAt)).pipe(Effect.flatMap(() => sendMessage(params))),
};
