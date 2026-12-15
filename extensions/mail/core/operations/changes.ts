import { UserError } from "@otter/runtime/logger";
import { supervised } from "@otter/runtime/background";
import { ALL_MAIL_LABEL_ID, type MessageSummary } from "@otter/contracts/mail-model";
import * as Effect from "effect/Effect";
import { attempt, evaluate, type Operations } from "@otter/runtime/effects";
import type { MailOperations } from "@otter/contracts/mail-operations";
import { inThreadChange, isFolderLabel } from "@otter/contracts";
import { capabilitiesOf, providerFor } from "../providers/index.ts";
import { providerKindOf } from "@otter/runtime/connections/account-store";
import * as mailStore from "../storage/mail-store.ts";
import { settleLabelWrite } from "./label-writes.ts";
import * as mailSync from "../sync/mail-sync.ts";
import { updateDockBadge } from "../sync/notifier.ts";
import { asString, asStringArray, requiredMailbox, requiredString } from "./input.ts";
import { mailboxSession } from "@otter/runtime/connections/session";
import { draftSession } from "./draft-sessions.ts";
import { deleteComposerDraft } from "./composer-draft.ts";

function mirrorMessages(accountId: string, fresh: MessageSummary[]) {
  return supervised(
    "Mail.mirrorMessages",
    evaluate(() => {
      mailStore.upsertMessages(accountId, fresh, { counted: true });
      updateDockBadge();
    }),
  );
}

function refreshMetadata(accountId: string, ids: string[]) {
  if (!ids.length) return Effect.void;
  return supervised(
    "Mail.refreshMetadata",
    attempt(() => providerFor(accountId).getSummaries(accountId, ids)).pipe(
      Effect.flatMap((fresh) => mirrorMessages(accountId, fresh)),
    ),
  );
}

/** The folder a conversation was acted on from, where Archive is a folder: one it has. */
function actedFrom(accountId: string, from: string | undefined): string | undefined {
  if (!from || !capabilitiesOf(accountId)?.archiveFolder) return undefined;
  if (from === ALL_MAIL_LABEL_ID || !isFolderLabel(from)) return undefined;
  return mailStore.getLabels(accountId).some((l) => l.id === from) ? from : undefined;
}

/** The cached messages of a conversation a change on it takes (contracts' `inThreadChange`). */
function threadMessageIds(
  accountId: string,
  threadId: string,
  add: string[],
  remove: string[],
  from: string | undefined,
): string[] {
  const scoped = !!capabilitiesOf(accountId)?.archiveFolder;
  return mailStore
    .getThreadMessages(accountId, threadId)
    .filter((m) => !scoped || inThreadChange(m.labelIds, add, remove, from))
    .map((m) => m.id);
}

// Deleted elsewhere: drop the stale row, as sync would, instead of failing the write.
function forgetIfGone(accountId: string, messageId: string, err: unknown): void {
  if (providerFor(accountId).errorKind(err) !== "notFound") throw err;
  mailSync.forgetMessage(accountId, messageId);
}

// IMAP keeps a copy of a message per address it was delivered to (alias mailboxes): the reader
// shows it once, so reading, flagging and moving it take every copy.
function copiesOf(accountId: string, messageId: string, sameFolder: boolean): string[] {
  return providerKindOf(accountId) === "imap"
    ? mailStore.getCopies(accountId, messageId, sameFolder)
    : [messageId];
}

export const changes = {
  modifyMessage: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const messageId = yield* requiredString(p?.messageId, "messageId");
      const addLabelIds = asStringArray(p?.addLabelIds);
      const removeLabelIds = asStringArray(p?.removeLabelIds);
      const flagsOnly = [...(addLabelIds ?? []), ...(removeLabelIds ?? [])].every((id) =>
        ["UNREAD", "STARRED"].includes(id),
      );
      const ids = copiesOf(accountId, messageId, !flagsOnly);
      return yield* settleLabelWrite(
        "gmail:modifyMessage",
        accountId,
        ids,
        addLabelIds ?? [],
        removeLabelIds ?? [],
        (id) =>
          attempt(() =>
            providerFor(accountId).modifyMessage(accountId, id, { addLabelIds, removeLabelIds }),
          ).pipe(Effect.catch((error) => evaluate(() => forgetIfGone(accountId, id, error)))),
      );
    }),

  trashMessage: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const messageId = yield* requiredString(p?.messageId, "messageId");
      const ids = copiesOf(accountId, messageId, true);
      return yield* settleLabelWrite("gmail:trashMessage", accountId, ids, ["TRASH"], [], (id) =>
        attempt(() => providerFor(accountId).trashMessage(accountId, id)).pipe(
          Effect.andThen(refreshMetadata(accountId, [id])),
        ),
      );
    }),

  modifyThread: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const threadId = yield* requiredString(p?.threadId, "threadId");
      const addLabelIds = asStringArray(p?.addLabelIds);
      const removeLabelIds = asStringArray(p?.removeLabelIds);
      const from = actedFrom(accountId, asString(p?.from));
      return yield* settleLabelWrite(
        "gmail:modifyThread",
        accountId,
        threadMessageIds(accountId, threadId, addLabelIds ?? [], removeLabelIds ?? [], from),
        addLabelIds ?? [],
        removeLabelIds ?? [],
        attempt(() =>
          providerFor(accountId).modifyThread(
            accountId,
            threadId,
            { addLabelIds, removeLabelIds },
            from,
          ),
        ),
        { thread: !from },
      );
    }),

  trashThread: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const threadId = yield* requiredString(p?.threadId, "threadId");
      const from = actedFrom(accountId, asString(p?.from));
      const ids = threadMessageIds(accountId, threadId, ["TRASH"], [], from);
      return yield* settleLabelWrite(
        "gmail:trashThread",
        accountId,
        ids,
        ["TRASH"],
        [],
        attempt(() => providerFor(accountId).trashThread(accountId, threadId, from)).pipe(
          Effect.andThen(refreshMetadata(accountId, ids)),
        ),
      );
    }),

  discardThreadDrafts: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const messageId = yield* requiredString(p?.messageId, "messageId");
      const owner = mailboxSession(accountId);
      const labels = mailStore.getMessageLabelIds(accountId, messageId);
      if (!labels?.includes("DRAFT") || labels.includes("TRASH") || labels.includes("SPAM"))
        return yield* Effect.fail(new UserError("This draft is no longer available."));
      const provider = providerFor(accountId);
      const revision = provider.getDraftRevision
        ? (mailStore.getStoredDraftRevision(accountId, messageId) ?? undefined)
        : messageId;
      const draftId =
        mailStore.getDraftId(accountId, messageId) ??
        (yield* attempt(() => provider.findDraftId(accountId, messageId)));
      yield* evaluate(owner.assertActive);
      if (!draftId)
        return yield* Effect.fail(
          new UserError("Couldn’t find this draft. Refresh Drafts and try again."),
        );
      const session = draftSession(accountId, undefined, draftId);
      const deleted = yield* session.run(deleteComposerDraft(session, revision));
      if (!deleted)
        return yield* Effect.fail(
          new UserError("This draft changed. Open it again before discarding it."),
        );
      mailStore.deleteMessage(accountId, messageId);
      return { ok: true as const };
    }),

  untrashThread: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const threadId = yield* requiredString(p?.threadId, "threadId");
      const ids = threadMessageIds(accountId, threadId, [], ["TRASH"], undefined);
      return yield* settleLabelWrite(
        "gmail:untrashThread",
        accountId,
        ids,
        [],
        ["TRASH"],
        attempt(() => providerFor(accountId).untrashThread(accountId, threadId)).pipe(
          Effect.flatMap((fresh) => mirrorMessages(accountId, fresh)),
        ),
      );
    }),

  untrashMessage: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const messageId = yield* requiredString(p?.messageId, "messageId");
      const ids = copiesOf(accountId, messageId, true);
      return yield* settleLabelWrite("gmail:untrashMessage", accountId, ids, [], ["TRASH"], (id) =>
        attempt(() => providerFor(accountId).untrashMessage(accountId, id)).pipe(
          Effect.flatMap((fresh) => mirrorMessages(accountId, fresh)),
        ),
      );
    }),

  deleteThreadsForever: (p) =>
    Effect.gen(function* () {
      const threadIds = asStringArray(p?.threadIds) ?? [];

      const accountId = yield* requiredMailbox(p?.accountId);
      // Only messages actually in Trash/Spam: a conversation is listed there if
      // ANY message is, and its other messages (a new Inbox reply, your Sent
      // replies) must survive — like Gmail's own "Delete forever".
      const messageIds: string[] = [];
      for (const threadId of threadIds) {
        for (const m of mailStore.getThreadMessages(accountId, threadId)) {
          if (m.labelIds.includes("TRASH") || m.labelIds.includes("SPAM")) messageIds.push(m.id);
        }
      }
      const owner = mailboxSession(accountId);
      if (messageIds.length > 0)
        yield* attempt(() => providerFor(accountId).deleteForever(accountId, messageIds));
      yield* evaluate(owner.assertActive);
      for (const id of messageIds) mailStore.deleteMessage(accountId, id);
      updateDockBadge();
      return { ok: true as const };
    }),

  markLabelRead: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const labelId = yield* requiredString(p?.labelId, "labelId");
      const ids = [
        ...new Set(
          mailStore
            .getUnreadIdsForLabel(accountId, labelId)
            .flatMap((id) => copiesOf(accountId, id, false)),
        ),
      ];
      if (ids.length === 0) return { ok: true as const, count: 0 };
      const result = yield* settleLabelWrite(
        "gmail:markLabelRead",
        accountId,
        ids,
        [],
        ["UNREAD"],
        attempt(() => providerFor(accountId).markRead(accountId, ids)),
      );
      return { ...result, count: ids.length };
    }),

  emptyFolder: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const labelId = yield* requiredString(p?.labelId, "labelId");
      if (labelId !== "SPAM" && labelId !== "TRASH") {
        return yield* Effect.fail(new Error("Only Junk and Trash can be emptied."));
      }
      const owner = mailboxSession(accountId);
      const messageIds = yield* attempt(() =>
        providerFor(accountId).emptyFolder(
          accountId,
          labelId,
          mailStore.getMessageIdsForLabel(accountId, labelId),
        ),
      );
      yield* evaluate(owner.assertActive);
      for (const id of messageIds) mailStore.deleteMessage(accountId, id);
      mailStore.recountLabels(accountId, [labelId]);
      updateDockBadge();

      return { deleted: messageIds.length };
    }),
} satisfies Partial<Operations<MailOperations>>;
