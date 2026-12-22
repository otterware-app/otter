import { undisturbed } from "@otter/runtime/sql-client";
import * as Effect from "effect/Effect";
import { evaluate } from "@otter/runtime/effects";
import { logger } from "@otter/runtime/logger";
import { mailboxSession } from "@otter/runtime/connections/session";
import { providerFor } from "../providers/index.ts";
import { DraftChanged } from "../providers/provider.ts";
import * as mailStore from "../storage/mail-store.ts";
import { mirrorDraft, type DraftContent, type DraftSession } from "./draft-sessions.ts";

export const replyHeaders = Effect.fn("Mail.replyHeaders")(function* (
  accountId: string,
  messageId: string,
) {
  const owner = mailboxSession(accountId);
  let headers = yield* mailStore.getStoredReplyHeaders(accountId, messageId);
  if (!headers.messageIdHeader) {
    const fetched = yield* Effect.result(
      (yield* evaluate(() => providerFor(accountId))).getReplyHeaders(accountId, messageId),
    );
    yield* evaluate(owner.assertActive);
    if (fetched._tag === "Failure") return {};
    headers = fetched.success;
    yield* undisturbed(
      Effect.andThen(
        evaluate(owner.assertActive),
        mailStore
          .setReplyHeaders(accountId, messageId, headers.messageIdHeader, headers.referencesHeader)
          .pipe(Effect.ignore),
      ),
    );
  }
  if (!headers.messageIdHeader) return {};
  return {
    inReplyTo: headers.messageIdHeader,
    references: [headers.referencesHeader, headers.messageIdHeader].filter(Boolean).join(" "),
  };
});

export const finalDraft = Effect.fn("Mail.finalDraft")(function* (
  session: DraftSession,
  content: DraftContent & { threadId?: string },
  fingerprint: string,
  expectRevision?: string,
) {
  const { owner, draftId } = session;
  const { accountId } = owner;
  if (!draftId) return;
  if (session.saved(draftId)?.fingerprint === fingerprint) return draftId;
  const saved = yield* Effect.result(
    Effect.flatMap(
      evaluate(() => providerFor(accountId)),
      (provider) => provider.saveDraft(accountId, { ...content, draftId }),
    ),
  );
  yield* evaluate(owner.assertActive);
  if (saved._tag === "Failure") {
    if (expectRevision) return yield* Effect.fail(saved.failure);
    logger.info("mail", "Could not update a draft before sending");
    return;
  }
  const res = saved.success;
  session.remember(res.draftId, fingerprint, res.messageId, res.revision);
  yield* mirrorDraft(owner, res, content);
  yield* evaluate(owner.assertActive);
  return res.draftId;
});

export const deleteComposerDraft = Effect.fn("Mail.deleteComposerDraft")(function* (
  session: DraftSession,
  expectRevision?: string,
) {
  const { owner, draftId } = session;
  if (!draftId) return true;
  const { accountId } = owner;
  yield* evaluate(owner.assertActive);
  const provider = yield* evaluate(() => providerFor(accountId));
  const result = yield* Effect.result(provider.deleteDraft(accountId, draftId, expectRevision));
  return yield* undisturbed(
    Effect.gen(function* () {
      yield* evaluate(owner.assertActive);
      if (result._tag === "Failure" && result.failure instanceof DraftChanged) return false;
      if (result._tag === "Failure" && provider.errorKind(result.failure) !== "notFound")
        return yield* Effect.fail(result.failure);
      const messageId =
        result._tag === "Success" ? result.success.messageId : session.saved(draftId)?.messageId;
      session.forget(draftId);
      if (messageId) yield* mailStore.deleteMessage(accountId, messageId);
      return true;
    }),
  );
});
