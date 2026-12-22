import { atomic } from "../storage/database.ts";
import { UserError } from "@otter/runtime/logger";
import { supervised } from "@otter/runtime/background";
import { ALL_MAIL_LABEL_ID, type MessageSummary } from "@otter/contracts/mail-model";
import * as Effect from "effect/Effect";
import { evaluate, type Operations } from "@otter/runtime/effects";
import type { MailOperations } from "@otter/contracts/mail-operations";
import { inThreadChange, isFolderLabel } from "@otter/contracts";
import { capabilitiesOf, providerFor } from "../providers/index.ts";
import { providerKindOf } from "@otter/runtime/connections/account-store";
import * as mailStore from "../storage/mail-store.ts";
import { commit } from "@otter/runtime/writes";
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
    atomic(
      Effect.gen(function* () {
        yield* mailStore.upsertMessages(accountId, fresh, { counted: true });
        yield* updateDockBadge();
      }),
    ),
  );
}

function refreshMetadata(accountId: string, ids: string[]) {
  if (!ids.length) return Effect.void;
  return supervised(
    "Mail.refreshMetadata",
    Effect.flatMap(providerFor(accountId).getSummaries(accountId, ids), (fresh) =>
      mirrorMessages(accountId, fresh),
    ),
  );
}

/** The folder a conversation was acted on from, where Archive is a folder: one it has. */
const actedFrom = Effect.fnUntraced(function* (accountId: string, from: string | undefined) {
  if (!from || !capabilitiesOf(accountId)?.archiveFolder) return undefined;
  if (from === ALL_MAIL_LABEL_ID || !isFolderLabel(from)) return undefined;
  return (yield* mailStore.getLabels(accountId)).some((l) => l.id === from) ? from : undefined;
});

/** The cached messages of a conversation a change on it takes (contracts' `inThreadChange`). */
const threadMessageIds = Effect.fnUntraced(function* (
  accountId: string,
  threadId: string,
  add: string[],
  remove: string[],
  from: string | undefined,
) {
  const scoped = !!capabilitiesOf(accountId)?.archiveFolder;
  return (yield* mailStore.getThreadMessages(accountId, threadId))
    .filter((m) => !scoped || inThreadChange(m.labelIds, add, remove, from))
    .map((m) => m.id);
});

// Deleted elsewhere: drop the stale row, as sync would, instead of failing the write.
const forgetIfGone = Effect.fnUntraced(function* (
  accountId: string,
  messageId: string,
  err: Error,
) {
  if (providerFor(accountId).errorKind(err) !== "notFound") return yield* Effect.fail(err);
  yield* mailSync.forgetMessage(accountId, messageId);
}, atomic);

// IMAP keeps a copy of a message per address it was delivered to (alias mailboxes): the reader
// shows it once, so reading, flagging and moving it take every copy.
const copiesOf = Effect.fnUntraced(function* (
  accountId: string,
  messageId: string,
  sameFolder: boolean,
) {
  return providerKindOf(accountId) === "imap"
    ? yield* mailStore.getCopies(accountId, messageId, sameFolder)
    : [messageId];
});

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
      const ids = yield* copiesOf(accountId, messageId, !flagsOnly);
      return yield* settleLabelWrite(
        "gmail:modifyMessage",
        accountId,
        ids,
        addLabelIds ?? [],
        removeLabelIds ?? [],
        (id) =>
          providerFor(accountId)
            .modifyMessage(accountId, id, { addLabelIds, removeLabelIds })
            .pipe(Effect.catch((error) => forgetIfGone(accountId, id, error))),
      );
    }),

  trashMessage: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const messageId = yield* requiredString(p?.messageId, "messageId");
      const ids = yield* copiesOf(accountId, messageId, true);
      return yield* settleLabelWrite("gmail:trashMessage", accountId, ids, ["TRASH"], [], (id) =>
        Effect.andThen(
          providerFor(accountId).trashMessage(accountId, id),
          refreshMetadata(accountId, [id]),
        ),
      );
    }),

  modifyThread: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const threadId = yield* requiredString(p?.threadId, "threadId");
      const addLabelIds = asStringArray(p?.addLabelIds);
      const removeLabelIds = asStringArray(p?.removeLabelIds);
      const from = yield* actedFrom(accountId, asString(p?.from));
      return yield* settleLabelWrite(
        "gmail:modifyThread",
        accountId,
        yield* threadMessageIds(accountId, threadId, addLabelIds ?? [], removeLabelIds ?? [], from),
        addLabelIds ?? [],
        removeLabelIds ?? [],
        providerFor(accountId).modifyThread(
          accountId,
          threadId,
          { addLabelIds, removeLabelIds },
          from,
        ),
        { thread: !from },
      );
    }),

  trashThread: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const threadId = yield* requiredString(p?.threadId, "threadId");
      const from = yield* actedFrom(accountId, asString(p?.from));
      const ids = yield* threadMessageIds(accountId, threadId, ["TRASH"], [], from);
      return yield* settleLabelWrite(
        "gmail:trashThread",
        accountId,
        ids,
        ["TRASH"],
        [],
        Effect.andThen(
          providerFor(accountId).trashThread(accountId, threadId, from),
          refreshMetadata(accountId, ids),
        ),
      );
    }),

  discardThreadDrafts: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const messageId = yield* requiredString(p?.messageId, "messageId");
      const owner = mailboxSession(accountId);
      const labels = yield* mailStore.getMessageLabelIds(accountId, messageId);
      if (!labels?.includes("DRAFT") || labels.includes("TRASH") || labels.includes("SPAM"))
        return yield* Effect.fail(new UserError("This draft is no longer available."));
      const provider = providerFor(accountId);
      const revision = provider.getDraftRevision
        ? ((yield* mailStore.getStoredDraftRevision(accountId, messageId)) ?? undefined)
        : messageId;
      const draftId =
        (yield* mailStore.getDraftId(accountId, messageId)) ??
        (yield* provider.findDraftId(accountId, messageId));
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
      yield* atomic(
        Effect.andThen(evaluate(owner.assertActive), mailStore.deleteMessage(accountId, messageId)),
      );
      return { ok: true as const };
    }),

  untrashThread: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const threadId = yield* requiredString(p?.threadId, "threadId");
      const ids = yield* threadMessageIds(accountId, threadId, [], ["TRASH"], undefined);
      return yield* settleLabelWrite(
        "gmail:untrashThread",
        accountId,
        ids,
        [],
        ["TRASH"],
        Effect.flatMap(providerFor(accountId).untrashThread(accountId, threadId), (fresh) =>
          mirrorMessages(accountId, fresh),
        ),
      );
    }),

  untrashMessage: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const messageId = yield* requiredString(p?.messageId, "messageId");
      const ids = yield* copiesOf(accountId, messageId, true);
      return yield* settleLabelWrite("gmail:untrashMessage", accountId, ids, [], ["TRASH"], (id) =>
        Effect.flatMap(providerFor(accountId).untrashMessage(accountId, id), (fresh) =>
          mirrorMessages(accountId, fresh),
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
        for (const m of yield* mailStore.getThreadMessages(accountId, threadId)) {
          if (m.labelIds.includes("TRASH") || m.labelIds.includes("SPAM")) messageIds.push(m.id);
        }
      }
      const owner = mailboxSession(accountId);
      if (messageIds.length > 0)
        yield* commit(providerFor(accountId).deleteForever(accountId, messageIds));
      yield* atomic(
        Effect.gen(function* () {
          yield* evaluate(owner.assertActive);
          for (const id of messageIds) yield* mailStore.deleteMessage(accountId, id);
        }),
      );
      yield* updateDockBadge();
      return { ok: true as const };
    }),

  markLabelRead: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const labelId = yield* requiredString(p?.labelId, "labelId");
      const ids = [
        ...new Set(
          (yield* Effect.forEach(yield* mailStore.getUnreadIdsForLabel(accountId, labelId), (id) =>
            copiesOf(accountId, id, false),
          )).flat(),
        ),
      ];
      if (ids.length === 0) return { ok: true as const, count: 0 };
      const result = yield* settleLabelWrite(
        "gmail:markLabelRead",
        accountId,
        ids,
        [],
        ["UNREAD"],
        providerFor(accountId).markRead(accountId, ids),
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
      const messageIds = yield* commit(
        providerFor(accountId).emptyFolder(
          accountId,
          labelId,
          yield* mailStore.getMessageIdsForLabel(accountId, labelId),
        ),
      );
      yield* atomic(
        Effect.gen(function* () {
          yield* evaluate(owner.assertActive);
          for (const id of messageIds) yield* mailStore.deleteMessage(accountId, id);
          yield* mailStore.recountLabels(accountId, [labelId]);
        }),
      );
      yield* updateDockBadge();

      return { deleted: messageIds.length };
    }),
} satisfies Partial<Operations<MailOperations>>;
