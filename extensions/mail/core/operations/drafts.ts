import { undisturbed } from "@otter/runtime/sql-client";
import * as Effect from "effect/Effect";
import { evaluate, type Operations } from "@otter/runtime/effects";
import type { MailOperations } from "@otter/contracts/mail-operations";
import { UserError } from "@otter/runtime/logger";
import { guardSubmittedDraft } from "../storage/delivery-receipts.ts";
import { readFor, mailActivity } from "../activity.ts";
import { providerFor } from "../providers/index.ts";
import { DraftChanged, type MailProvider } from "../providers/provider.ts";
import * as mailStore from "../storage/mail-store.ts";
import { draftFingerprint, draftSession, mirrorDraft } from "./draft-sessions.ts";
import { asString, parseAttachments, requiredMailbox, requiredString } from "./input.ts";
import { deleteComposerDraft, replyHeaders } from "./composer-draft.ts";

const versionOf = Effect.fn("Mail.draftVersion")(function* (
  provider: MailProvider,
  accountId: string,
  draftId: string,
) {
  const messageId = yield* provider.getDraftVersion(accountId, draftId);
  if (!messageId) return { messageId: null, revision: null };
  const revision = provider.getDraftRevision
    ? yield* provider.getDraftRevision(accountId, draftId)
    : undefined;
  return { messageId, revision: revision ?? messageId };
});

const conflict = Effect.fn("Mail.draftConflict")(function* (
  provider: MailProvider,
  accountId: string,
  draftId: string,
) {
  const { messageId, revision } = yield* versionOf(provider, accountId, draftId);
  return messageId === null
    ? { gone: true as const, draftId }
    : { conflict: true as const, draftId, messageId, revision: revision ?? messageId };
});

export const drafts = {
  saveDraft: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const sessionKey = asString(p?.sessionKey);
      const content = {
        from: asString(p?.from),
        to: asString(p?.to) ?? "",
        cc: asString(p?.cc),
        bcc: asString(p?.bcc),
        subject: asString(p?.subject) ?? "",
        body: asString(p?.body) ?? "",
        bodyHtml: asString(p?.bodyHtml),
        attachments: yield* evaluate(() => parseAttachments(p?.attachments)),
      };
      const expectMessageId = asString(p?.expectMessageId);
      const session = draftSession(accountId, sessionKey, asString(p?.draftId));
      const { owner } = session;
      const save = Effect.gen(function* () {
        const { draftId } = session;
        const expectRevision = asString(p?.expectRevision);
        if (
          yield* undisturbed(
            Effect.andThen(
              evaluate(owner.assertActive),
              guardSubmittedDraft(accountId, sessionKey, draftId, expectRevision),
            ),
          )
        ) {
          if (draftId) return { gone: true as const, draftId };
          return yield* Effect.fail(
            new UserError("This message was already submitted. Check Sent and Scheduled."),
          );
        }
        const provider = yield* evaluate(() => providerFor(accountId));
        if (draftId && (expectMessageId || expectRevision)) {
          const { messageId, revision } = yield* versionOf(provider, accountId, draftId);
          yield* evaluate(owner.assertActive);
          if (messageId === null) return { gone: true as const, draftId };
          if (expectRevision ? revision !== expectRevision : messageId !== expectMessageId)
            return { conflict: true as const, draftId, messageId, revision: revision ?? messageId };
        }
        const threadId = asString(p?.threadId);
        const answered = threadId
          ? (yield* readFor(owner, mailStore.getThreadMessages(accountId, threadId))).findLast(
              (m) => !m.labelIds.includes("DRAFT"),
            )
          : undefined;
        const headers = answered ? yield* replyHeaders(accountId, answered.id) : {};
        const fingerprint = yield* draftFingerprint(content);
        yield* evaluate(owner.assertActive);
        const saved = yield* Effect.result(
          provider.saveDraft(accountId, {
            ...content,
            ...headers,
            draftId,
            expectRevision,
            threadId,
          }),
        );
        yield* evaluate(owner.assertActive);
        if (saved._tag === "Failure") {
          if (saved.failure instanceof DraftChanged && draftId)
            return yield* conflict(provider, accountId, draftId);
          return yield* Effect.fail(saved.failure);
        }
        const res = saved.success;
        session.remember(res.draftId, fingerprint, res.messageId, res.revision);
        yield* mirrorDraft(owner, res, content, sessionKey);
        yield* evaluate(owner.assertActive);
        return {
          draftId: res.draftId,
          messageId: res.messageId,
          threadId: res.threadId,
          revision: res.revision,
        };
      });
      // A caller can stop waiting, but the next send still needs the provider draft id.
      return yield* session.run(Effect.uninterruptible(save));
    }),

  getDraftForSession: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const key = yield* requiredString(p?.sessionKey, "sessionKey");
      // A reload can overtake the response to a first save. Wait for that
      // save to finish before looking up its local result.
      return yield* draftSession(accountId, key).run(mailStore.getDraftForSession(accountId, key));
    }),

  getDraftVersion: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const draftId = yield* requiredString(p?.draftId, "draftId");
      const provider = yield* evaluate(() => providerFor(accountId));
      const owner = mailActivity(accountId);
      const version = yield* versionOf(provider, accountId, draftId);
      yield* evaluate(owner.assertActive);
      return version;
    }),

  loadDraftVersion: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const draftId = yield* requiredString(p?.draftId, "draftId");
      const messageId = yield* requiredString(p?.messageId, "messageId");
      const owner = mailActivity(accountId);
      const provider = yield* evaluate(() => providerFor(accountId));
      const detail = yield* provider.getMessage(accountId, messageId);
      yield* evaluate(owner.assertActive);
      const current = yield* provider.getDraftVersion(accountId, draftId);
      yield* undisturbed(
        Effect.gen(function* () {
          yield* evaluate(owner.assertActive);
          if (
            current !== messageId ||
            detail.id !== messageId ||
            !detail.labelIds.includes("DRAFT") ||
            detail.labelIds.includes("TRASH") ||
            detail.labelIds.includes("SPAM")
          )
            return yield* Effect.fail(
              new UserError("This draft changed or was removed. Refresh Drafts and try again."),
            );
          yield* mailStore.upsertMessageDetail(accountId, detail, { counted: true });
          yield* mailStore.setDraftId(accountId, messageId, draftId);
          yield* mailStore.deleteOlderDraftVersions(accountId, draftId, messageId);
        }),
      );
      return detail;
    }),

  getDraftForMessage: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const messageId = yield* requiredString(p?.messageId, "messageId");
      const owner = mailActivity(accountId);
      const known = yield* readFor(owner, mailStore.getDraftId(accountId, messageId));
      if (known) return { draftId: known };
      const provider = yield* evaluate(() => providerFor(accountId));
      const draftId = yield* provider.findDraftId(accountId, messageId);
      yield* undisturbed(
        Effect.gen(function* () {
          yield* evaluate(owner.assertActive);
          if (draftId) yield* mailStore.setDraftId(accountId, messageId, draftId);
        }),
      );

      // A draft row whose draft can't be told apart: never save over a guess, or as a copy.
      if (
        !draftId &&
        (yield* readFor(owner, mailStore.getMessageLabelIds(accountId, messageId)))?.includes(
          "DRAFT",
        )
      ) {
        return { draftId, gone: true as const };
      }
      return { draftId };
    }),

  deleteDraft: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      // By id, or by composer session (its first save's reply may never have
      // reached the renderer). Waits for that session's queued saves first.
      const session = draftSession(accountId, asString(p?.sessionKey), asString(p?.draftId));
      const expected = asString(p?.expectRevision);
      const remove = Effect.gen(function* () {
        if (expected && session.draftId) {
          const provider = yield* evaluate(() => providerFor(accountId));
          const { revision } = yield* versionOf(provider, accountId, session.draftId);
          yield* evaluate(session.owner.assertActive);
          if (revision !== expected) return { ok: false };
        }
        return { ok: yield* deleteComposerDraft(session, expected) };
      });
      return yield* session.run(Effect.uninterruptible(remove));
    }),
} satisfies Partial<Operations<MailOperations>>;
