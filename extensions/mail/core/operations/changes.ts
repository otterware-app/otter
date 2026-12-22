import type { MailProvider } from "../providers/provider.ts";
import { undisturbed } from "@otter/runtime/sql-client";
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
import { mailboxSession, type MailboxSession } from "@otter/runtime/connections/session";
import { draftSession } from "./draft-sessions.ts";
import { deleteComposerDraft } from "./composer-draft.ts";

function mirrorMessages(owner: MailboxSession, fresh: MessageSummary[]) {
  return supervised(
    "Mail.mirrorMessages",
    undisturbed(
      Effect.gen(function* () {
        yield* evaluate(owner.assertActive);
        yield* mailStore.upsertMessages(owner.accountId, fresh, { counted: true });
        yield* updateDockBadge();
      }),
    ),
  );
}

function refreshMetadata(owner: MailboxSession, provider: MailProvider, ids: string[]) {
  const { accountId } = owner;
  if (!ids.length) return Effect.void;
  return supervised(
    "Mail.refreshMetadata",
    Effect.flatMap(provider.getSummaries(accountId, ids), (fresh) => mirrorMessages(owner, fresh)),
  );
}

/** The folder a conversation was acted on from, where Archive is a folder: one it has. */
const actedFrom = Effect.fnUntraced(function* (accountId: string, from: string | undefined) {
  if (!from || !(yield* evaluate(() => capabilitiesOf(accountId)))?.archiveFolder) return undefined;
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
  const scoped = !!(yield* evaluate(() => capabilitiesOf(accountId)))?.archiveFolder;
  return (yield* mailStore.getThreadMessages(accountId, threadId))
    .filter((m) => !scoped || inThreadChange(m.labelIds, add, remove, from))
    .map((m) => m.id);
});

// Deleted elsewhere: drop the stale row, as sync would, instead of failing the write.
const forgetIfGone = Effect.fnUntraced(function* (
  owner: MailboxSession,
  provider: MailProvider,
  messageId: string,
  err: Error,
) {
  yield* evaluate(owner.assertActive);
  const { accountId } = owner;
  if (provider.errorKind(err) !== "notFound") return yield* Effect.fail(err);
  yield* mailSync.forgetMessage(accountId, messageId);
}, undisturbed);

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
      const owner = mailboxSession(accountId);
      const provider = yield* evaluate(() => providerFor(accountId));
      const messageId = yield* requiredString(p?.messageId, "messageId");
      const addLabelIds = asStringArray(p?.addLabelIds);
      const removeLabelIds = asStringArray(p?.removeLabelIds);
      const flagsOnly = [...(addLabelIds ?? []), ...(removeLabelIds ?? [])].every((id) =>
        ["UNREAD", "STARRED"].includes(id),
      );
      const ids = yield* copiesOf(accountId, messageId, !flagsOnly);
      yield* evaluate(owner.assertActive);
      return yield* settleLabelWrite(
        "gmail:modifyMessage",
        owner,
        ids,
        addLabelIds ?? [],
        removeLabelIds ?? [],
        (id) =>
          provider
            .modifyMessage(accountId, id, { addLabelIds, removeLabelIds })
            .pipe(Effect.catch((error) => forgetIfGone(owner, provider, id, error))),
      );
    }),

  trashMessage: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const owner = mailboxSession(accountId);
      const provider = yield* evaluate(() => providerFor(accountId));
      const messageId = yield* requiredString(p?.messageId, "messageId");
      const ids = yield* copiesOf(accountId, messageId, true);
      yield* evaluate(owner.assertActive);
      return yield* settleLabelWrite("gmail:trashMessage", owner, ids, ["TRASH"], [], (id) =>
        Effect.andThen(
          provider.trashMessage(accountId, id),
          refreshMetadata(owner, provider, [id]),
        ),
      );
    }),

  modifyThread: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const owner = mailboxSession(accountId);
      const provider = yield* evaluate(() => providerFor(accountId));
      const threadId = yield* requiredString(p?.threadId, "threadId");
      const addLabelIds = asStringArray(p?.addLabelIds);
      const removeLabelIds = asStringArray(p?.removeLabelIds);
      const from = yield* actedFrom(accountId, asString(p?.from));
      yield* evaluate(owner.assertActive);
      return yield* settleLabelWrite(
        "gmail:modifyThread",
        owner,
        yield* threadMessageIds(accountId, threadId, addLabelIds ?? [], removeLabelIds ?? [], from),
        addLabelIds ?? [],
        removeLabelIds ?? [],
        provider.modifyThread(accountId, threadId, { addLabelIds, removeLabelIds }, from),
        { thread: !from },
      );
    }),

  trashThread: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const owner = mailboxSession(accountId);
      const provider = yield* evaluate(() => providerFor(accountId));
      const threadId = yield* requiredString(p?.threadId, "threadId");
      const from = yield* actedFrom(accountId, asString(p?.from));
      const ids = yield* threadMessageIds(accountId, threadId, ["TRASH"], [], from);
      yield* evaluate(owner.assertActive);
      return yield* settleLabelWrite(
        "gmail:trashThread",
        owner,
        ids,
        ["TRASH"],
        [],
        Effect.andThen(
          provider.trashThread(accountId, threadId, from),
          refreshMetadata(owner, provider, ids),
        ),
      );
    }),

  discardThreadDrafts: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const owner = mailboxSession(accountId);
      const provider = yield* evaluate(() => providerFor(accountId));
      const messageId = yield* requiredString(p?.messageId, "messageId");
      const labels = yield* mailStore.getMessageLabelIds(accountId, messageId);
      if (!labels?.includes("DRAFT") || labels.includes("TRASH") || labels.includes("SPAM"))
        return yield* Effect.fail(new UserError("This draft is no longer available."));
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
      yield* undisturbed(
        Effect.andThen(evaluate(owner.assertActive), mailStore.deleteMessage(accountId, messageId)),
      );
      return { ok: true as const };
    }),

  untrashThread: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const owner = mailboxSession(accountId);
      const provider = yield* evaluate(() => providerFor(accountId));
      const threadId = yield* requiredString(p?.threadId, "threadId");
      const ids = yield* threadMessageIds(accountId, threadId, [], ["TRASH"], undefined);
      yield* evaluate(owner.assertActive);
      return yield* settleLabelWrite(
        "gmail:untrashThread",
        owner,
        ids,
        [],
        ["TRASH"],
        Effect.flatMap(provider.untrashThread(accountId, threadId), (fresh) =>
          mirrorMessages(owner, fresh),
        ),
      );
    }),

  untrashMessage: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const owner = mailboxSession(accountId);
      const provider = yield* evaluate(() => providerFor(accountId));
      const messageId = yield* requiredString(p?.messageId, "messageId");
      const ids = yield* copiesOf(accountId, messageId, true);
      yield* evaluate(owner.assertActive);
      return yield* settleLabelWrite("gmail:untrashMessage", owner, ids, [], ["TRASH"], (id) =>
        Effect.flatMap(provider.untrashMessage(accountId, id), (fresh) =>
          mirrorMessages(owner, fresh),
        ),
      );
    }),

  deleteThreadsForever: (p) =>
    Effect.gen(function* () {
      const threadIds = asStringArray(p?.threadIds) ?? [];

      const accountId = yield* requiredMailbox(p?.accountId);
      const owner = mailboxSession(accountId);
      const provider = yield* evaluate(() => providerFor(accountId));
      // Only messages actually in Trash/Spam: a conversation is listed there if
      // ANY message is, and its other messages (a new Inbox reply, your Sent
      // replies) must survive — like Gmail's own "Delete forever".
      const messageIds: string[] = [];
      for (const threadId of threadIds) {
        for (const m of yield* mailStore.getThreadMessages(accountId, threadId)) {
          if (m.labelIds.includes("TRASH") || m.labelIds.includes("SPAM")) messageIds.push(m.id);
        }
      }
      yield* evaluate(owner.assertActive);
      if (messageIds.length > 0) yield* commit(provider.deleteForever(accountId, messageIds));
      yield* undisturbed(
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
      const owner = mailboxSession(accountId);
      const provider = yield* evaluate(() => providerFor(accountId));
      const labelId = yield* requiredString(p?.labelId, "labelId");
      const ids = [
        ...new Set(
          (yield* Effect.forEach(yield* mailStore.getUnreadIdsForLabel(accountId, labelId), (id) =>
            copiesOf(accountId, id, false),
          )).flat(),
        ),
      ];
      if (ids.length === 0) return { ok: true as const, count: 0 };
      yield* evaluate(owner.assertActive);
      const result = yield* settleLabelWrite(
        "gmail:markLabelRead",
        owner,
        ids,
        [],
        ["UNREAD"],
        provider.markRead(accountId, ids),
      );
      return { ...result, count: ids.length };
    }),

  emptyFolder: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const owner = mailboxSession(accountId);
      const provider = yield* evaluate(() => providerFor(accountId));
      const labelId = yield* requiredString(p?.labelId, "labelId");
      if (labelId !== "SPAM" && labelId !== "TRASH") {
        return yield* Effect.fail(new Error("Only Junk and Trash can be emptied."));
      }
      const cached = yield* mailStore.getMessageIdsForLabel(accountId, labelId);
      yield* evaluate(owner.assertActive);
      const messageIds = yield* commit(provider.emptyFolder(accountId, labelId, cached));
      yield* undisturbed(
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
