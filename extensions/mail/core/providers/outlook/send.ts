import { undisturbed } from "@otter/runtime/sql-client";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";

import * as S from "effect/Schema";
import { toBase64, utf8Encode } from "@otter/shared/bytes";
import { asError, evaluate } from "@otter/runtime/effects";
import { logger, UserError } from "@otter/runtime/logger";
import { sharedMailbox } from "@otter/runtime/connections/account-store";
import { mailboxSession, type MailboxSession } from "@otter/runtime/connections/session";
import * as store from "../../storage/mail-store.ts";
import { attachmentFingerprint, splitAddressList } from "../../outgoing.ts";
import type { ComposeAttachment } from "@otter/contracts/mail-model";
import {
  DraftChanged,
  SendUncertain,
  type DraftSave,
  type OutgoingMail,
  type SavedDraft,
  type ScheduleOutcome,
  type SubmissionContext,
} from "../provider.ts";
import { attach, draftFiles, verifyUpload, type Uploaded } from "./draft-files.ts";
import { folderLabel, isSyncedFolder, stillInMailbox, wellKnownId } from "./folders.ts";
import { askGraph, isNotFound, GraphError, tellGraph } from "@otter/runtime/connections/graph";
import * as answers from "./answers.ts";
import type { DraftMessage } from "./answers.ts";
import { messagePath } from "./messages.ts";

type Recipient = { emailAddress: { address: string; name?: string } };

function recipients(list: string | undefined): Recipient[] {
  return (list ? splitAddressList(list) : []).flatMap((entry) => {
    const match = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(entry);
    const address = (match?.[2] ?? entry).trim();
    if (!address.includes("@")) return [];
    const name = match?.[1]?.trim();
    return [{ emailAddress: name ? { address, name } : { address } }];
  });
}

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function fields(
  accountId: string,
  mail: Omit<OutgoingMail, "inReplyTo" | "references" | "attachments">,
) {
  return {
    ...(sharedMailbox(accountId) && { from: { emailAddress: { address: accountId } } }),
    subject: mail.subject,
    body: mail.bodyHtml
      ? { contentType: "html", content: mail.bodyHtml }
      : {
          contentType: "html",
          content: `<div style="white-space: pre-wrap">${escapeHtml(mail.body)}</div>`,
        },
    toRecipients: recipients(mail.to),
    ccRecipients: recipients(mail.cc),
    bccRecipients: recipients(mail.bcc),
  };
}

const messageByHeader = (accountId: string, header: string) => {
  const filter = encodeURIComponent(`internetMessageId eq '${header.replace(/'/g, "''")}'`);
  return Effect.map(
    askGraph(answers.found, accountId, `/me/messages?$filter=${filter}&$select=id&$top=1`),
    ({ value }) => value?.[0]?.id ?? null,
  );
};

const repliedTo = Effect.fnUntraced(function* (
  accountId: string,
  inReplyTo: string | undefined,
  threadId: string | undefined,
) {
  if (inReplyTo) {
    const id = yield* messageByHeader(accountId, inReplyTo);
    if (id) return id;
  }
  if (!threadId) return null;
  const latest = (yield* store.getThreadMessages(accountId, threadId))
    .filter((m) => !m.labelIds.includes("DRAFT"))
    .sort((a, b) => b.date - a.date)[0];
  return latest?.id ?? null;
});

type Content = Omit<OutgoingMail, "inReplyTo" | "references" | "attachments">;

const createReply = Effect.fnUntraced(function* (
  owner: MailboxSession,
  mail: Content,
  replyTo: string,
): Effect.fn.Return<DraftMessage, Error | GraphError> {
  const { accountId } = owner;
  const reply = yield* askGraph(answers.draft, accountId, `${messagePath(replyTo)}/createReply`, {
    method: "POST",
  });
  yield* evaluate(owner.assertActive);
  return yield* askGraph(answers.draft, accountId, messagePath(reply.id), {
    method: "PATCH",
    body: fields(accountId, mail),
  }).pipe(Effect.tapError(() => discardIfCurrent(owner, reply.id)));
});

const createDraft = Effect.fnUntraced(function* (
  accountId: string,
  mail: Content,
  replyTo: string | null,
) {
  const owner = mailboxSession(accountId);
  const reply = replyTo
    ? yield* createReply(owner, mail, replyTo).pipe(
        Effect.catchTag("GraphError", (error) =>
          isNotFound(error) ? Effect.succeed(null) : Effect.fail(error),
        ),
      )
    : null;
  if (reply) return reply;
  yield* evaluate(owner.assertActive);
  return yield* askGraph(answers.draft, accountId, "/me/messages", {
    method: "POST",
    body: fields(accountId, mail),
  });
});

const discardIfCurrent = (owner: MailboxSession, id: string) =>
  Effect.suspend(() =>
    owner.current()
      ? Effect.ignore(
          tellGraph(owner.accountId, `${messagePath(id)}/permanentDelete`, { method: "POST" }),
        )
      : Effect.void,
  );

const onUncertain = (cause: unknown) => new SendUncertain({ cause });

/** `/send`. When its answer is lost, the message tells: sent, still in Drafts, or unknown. */
const submit = Effect.fnUntraced(function* (
  accountId: string,
  id: string,
): Effect.fn.Return<void, Error | SendUncertain> {
  const owner = mailboxSession(accountId);
  const sent: Effect.Effect<void, Error | GraphError | SendUncertain> = tellGraph(
    accountId,
    `${messagePath(id)}/send`,
    { method: "POST", onUncertain },
  );
  return yield* sent.pipe(
    Effect.catchTag("GraphError", (error) =>
      Effect.fail(
        error.status === 403 && sharedMailbox(accountId)
          ? new UserError(
              `Exchange refused to send from ${accountId}. Ask your administrator for Send As or Send on Behalf permission.`,
            )
          : error,
      ),
    ),
    Effect.catchTag(
      "SendUncertain",
      Effect.fnUntraced(function* (error: SendUncertain) {
        if (!owner.current()) return yield* Effect.fail(error);
        const message = yield* askGraph(
          answers.draft,
          accountId,
          `${messagePath(id)}?$select=id,isDraft,parentFolderId`,
        ).pipe(Effect.orElseSucceed(() => null));
        if (message?.isDraft === false) return;
        if (!owner.current() || !message?.parentFolderId || message.isDraft !== true)
          return yield* Effect.fail(error);
        const drafts = yield* wellKnownId(accountId, "drafts").pipe(
          Effect.orElseSucceed(() => null),
        );
        const neverLeft = message.parentFolderId === drafts;
        return yield* Effect.fail(neverLeft ? asError(error.cause) : error);
      }),
    ),
  );
});

const syncAttachments = Effect.fnUntraced(function* (
  accountId: string,
  saved: DraftMessage,
  attachments: ComposeAttachment[],
): Effect.fn.Return<Uploaded[] | undefined, Error | DraftChanged> {
  const owner = mailboxSession(accountId);
  const path = `${messagePath(saved.id)}/attachments`;
  const remove = yield* draftFiles(accountId, saved.id);
  if (!remove.length && !attachments.length) return;
  yield* evaluate(owner.assertActive);
  if (saved.changeKey && (yield* getDraftRevision(accountId, saved.id)) !== saved.changeKey)
    return yield* new DraftChanged();
  for (const current of remove) {
    yield* evaluate(owner.assertActive);
    yield* tellGraph(accountId, `${path}/${encodeURIComponent(current.id)}`, {
      method: "DELETE",
    });
  }
  yield* evaluate(owner.assertActive);
  return yield* attach(accountId, saved.id, attachments);
});

/**
 * Has Exchange send a draft at `sendAt`: PidTagDeferredSendTime, a MAPI
 * property Graph has no field for. After `/send` Exchange holds the message,
 * locked against edits and moves, and sends it then, with Otter closed.
 * It waits in the Outbox, which isn't synced, rather than in Drafts, where it
 * would show as a draft nobody can edit. It keeps its id, then in Sent Items.
 */
const hold = Effect.fnUntraced(function* (accountId: string, id: string, sendAt: number) {
  const owner = mailboxSession(accountId);
  yield* tellGraph(accountId, messagePath(id), {
    method: "PATCH",
    body: {
      singleValueExtendedProperties: [
        { id: "SystemTime 0x3FEF", value: new Date(sendAt).toISOString() },
      ],
    },
  });
  yield* evaluate(owner.assertActive);
  yield* tellGraph(accountId, `${messagePath(id)}/move`, {
    method: "POST",
    body: { destinationId: "outbox" },
  });
});

export const send = Effect.fnUntraced(function* (
  accountId: string,
  mail: OutgoingMail,
  sendAt?: number,
  context?: SubmissionContext,
): Effect.fn.Return<{ messageId: string }, Error | SendUncertain> {
  if (recipients(mail.to).length + recipients(mail.cc).length + recipients(mail.bcc).length === 0)
    return yield* Effect.fail(new Error("Add at least one recipient."));
  const owner = mailboxSession(accountId);
  const replyTo = yield* repliedTo(accountId, mail.inReplyTo, mail.threadId);
  yield* evaluate(owner.assertActive);
  const draft = yield* createDraft(accountId, mail, replyTo);
  yield* evaluate(owner.assertActive);
  const complete = Effect.gen(function* () {
    if (context?.linkDraft) yield* context.linkDraft(draft.id, context.savedRevision);
    if (mail.attachments?.length) yield* attach(accountId, draft.id, mail.attachments);
    yield* evaluate(owner.assertActive);
    if (sendAt !== undefined) yield* hold(accountId, draft.id, sendAt);
    yield* evaluate(owner.assertActive);
    yield* submit(accountId, draft.id);
  });
  return yield* complete.pipe(
    Effect.as({ messageId: draft.id }),
    Effect.catchTag(
      "SendUncertain",
      (error) => Effect.fail(new SendUncertain({ cause: error.cause, draftId: draft.id })),
      (error) => Effect.andThen(discardIfCurrent(owner, draft.id), Effect.fail(error)),
    ),
  );
});

/** Removes the draft that was sent, unless it changed meanwhile: then it's kept, to be seen. */
const removeSentDraft = (owner: MailboxSession, draftId: string, expected: string) =>
  deleteDraft(owner.accountId, draftId, expected).pipe(
    Effect.flatMap(({ messageId }) =>
      undisturbed(
        Effect.gen(function* () {
          if (owner.current() && messageId) yield* store.deleteMessage(owner.accountId, messageId);
        }),
      ),
    ),
    Effect.catchTag("DraftChanged", () => Effect.void),
    Effect.catch((error) =>
      Effect.sync(() => {
        if (owner.current()) logger.failure("outlook", "Could not remove a sent draft", error);
      }),
    ),
  );

export const sendDraft = Effect.fnUntraced(function* (
  accountId: string,
  draftId: string,
  mail: OutgoingMail,
  context?: SubmissionContext,
  sendAt?: number,
) {
  const owner = mailboxSession(accountId);
  const revision = yield* getDraftRevision(accountId, draftId);
  yield* evaluate(owner.assertActive);
  if (!revision || (context?.expectRevision && context.expectRevision !== revision))
    return yield* Effect.fail(
      new UserError(
        "This draft changed or was removed. Check Drafts and Sent before sending again.",
      ),
    );
  const expected = context?.expectRevision ?? context?.savedRevision ?? revision;
  const sent = yield* send(accountId, mail, sendAt, { ...context, savedRevision: expected });
  if (owner.current() && revision === expected) yield* removeSentDraft(owner, draftId, expected);
  return sent;
});

export const scheduleSend = (
  accountId: string,
  mail: OutgoingMail,
  sendAt: number,
  draftId?: string,
  context?: SubmissionContext,
) =>
  draftId
    ? sendDraft(accountId, draftId, mail, context, sendAt)
    : send(accountId, mail, sendAt, context);

/**
 * Deleting a held message is what cancels it (Exchange won't move or edit
 * it). Then the message says which won: still a draft, cancelled, and purged
 * so it doesn't sit in Deleted Items beside the restored draft; or sent, and
 * put back in Sent Items.
 */
export const cancelScheduledSend = (accountId: string, id: string) =>
  Effect.gen(function* (): Effect.fn.Return<ScheduleOutcome, Error | SendUncertain | GraphError> {
    const owner = mailboxSession(accountId);
    yield* tellGraph(accountId, messagePath(id), { method: "DELETE" });
    yield* evaluate(owner.assertActive);
    const message = yield* askGraph(
      answers.draft,
      accountId,
      `${messagePath(id)}?$select=id,isDraft`,
    );
    yield* evaluate(owner.assertActive);
    if (message.isDraft === false) {
      yield* tellGraph(accountId, `${messagePath(id)}/move`, {
        method: "POST",
        body: { destinationId: "sentitems" },
      });
      return "sent";
    }
    if (message.isDraft !== true) return yield* new SendUncertain();
    yield* tellGraph(accountId, `${messagePath(id)}/permanentDelete`, { method: "POST" });
    return "cancelled";
  }).pipe(
    Effect.catchTag("GraphError", (error) =>
      isNotFound(error) ? Effect.succeed("cancelled" as const) : Effect.fail(error),
    ),
  );

export const sendRaw = (accountId: string, raw: string) =>
  tellGraph(accountId, "/me/sendMail", {
    method: "POST",
    onUncertain,
    body: toBase64(utf8Encode(raw)),
    contentType: "text/plain",
  });

/** A draft still being written: not discarded to Deleted Items, nor deleted from there. */
const isLiveDraft = Effect.fnUntraced(function* (accountId: string, message: DraftMessage) {
  const folder = message.parentFolderId ?? undefined;
  if (message.isDraft !== true) return false;
  if (folderLabel(accountId, folder) === "TRASH" || !isSyncedFolder(accountId, folder))
    return false;
  const inMailbox = yield* stillInMailbox(accountId, folder);
  return inMailbox && folderLabel(accountId, folder) !== "TRASH";
});

type ExistingDraft = DraftSave & { draftId: string };

const patchDraft = (accountId: string, draft: ExistingDraft, current: DraftMessage) => {
  const etag = draft.expectRevision && current["@odata.etag"];
  return askGraph(answers.draft, accountId, messagePath(draft.draftId), {
    method: "PATCH",
    body: fields(accountId, draft),
    ...(etag ? { headers: { "If-Match": etag } } : {}),
  });
};

const updateLiveDraft = (accountId: string, draft: ExistingDraft) => {
  const { draftId, expectRevision } = draft;
  return Effect.gen(function* (): Effect.fn.Return<
    { saved: DraftMessage; replacedRevision: string } | null,
    Error | DraftChanged | GraphError
  > {
    const owner = mailboxSession(accountId);
    const current = yield* askGraph(
      answers.draft,
      accountId,
      `${messagePath(draftId)}?$select=id,isDraft,changeKey,parentFolderId`,
    );
    const live = yield* isLiveDraft(accountId, current);
    const revision = live ? (current.changeKey ?? current.id) : null;
    yield* evaluate(owner.assertActive);
    if (expectRevision && expectRevision !== revision) return yield* new DraftChanged();
    if (revision === null) return null;
    return { saved: yield* patchDraft(accountId, draft, current), replacedRevision: revision };
  }).pipe(
    Effect.catchTag("GraphError", (error): Effect.Effect<null, DraftChanged | GraphError> => {
      if (error.status === 412) return Effect.fail(new DraftChanged());
      if (!isNotFound(error)) return Effect.fail(error);
      return expectRevision ? Effect.fail(new DraftChanged()) : Effect.succeed(null);
    }),
  );
};

const savedAttachmentsKey = (accountId: string, draftId: string) =>
  `outlookDraftAttachments:${accountId}:${draftId}`;

const attachmentsRecord = S.Struct({
  fingerprint: S.optional(S.String),
  revision: S.optional(S.NullOr(S.String)),
});
const readAttachmentsRecord = S.decodeUnknownOption(S.fromJsonString(attachmentsRecord));

const savedAttachments = (accountId: string, draftId: string) =>
  store.getKv(savedAttachmentsKey(accountId, draftId)).pipe(
    Effect.map((saved) => Option.getOrUndefined(readAttachmentsRecord(saved)) ?? {}),
    Effect.orElseSucceed((): typeof attachmentsRecord.Type => ({})),
  );

const writeDraft = Effect.fnUntraced(function* (
  accountId: string,
  draft: DraftSave,
  fingerprint: string,
): Effect.fn.Return<{ saved: DraftMessage; uploaded?: Uploaded[] }, Error | DraftChanged> {
  const owner = mailboxSession(accountId);
  const { draftId, attachments = [] } = draft;
  const updated = draftId ? yield* updateLiveDraft(accountId, { ...draft, draftId }) : null;
  yield* evaluate(owner.assertActive);
  if (updated) {
    const { saved, replacedRevision } = updated;
    const before = yield* savedAttachments(accountId, draftId!);
    if (before.fingerprint === fingerprint && before.revision === replacedRevision)
      return { saved };
    return { saved, uploaded: yield* syncAttachments(accountId, saved, attachments) };
  }
  const replyTo = yield* repliedTo(accountId, undefined, draft.threadId);
  yield* evaluate(owner.assertActive);
  const saved = yield* createDraft(accountId, draft, replyTo);
  yield* evaluate(owner.assertActive);
  if (!attachments.length) return { saved };
  const uploaded = yield* attach(accountId, saved.id, attachments).pipe(
    Effect.tapError(() => discardIfCurrent(owner, saved.id)),
  );
  return { saved, uploaded };
});

export const saveDraft = Effect.fnUntraced(function* (
  accountId: string,
  draft: DraftSave,
): Effect.fn.Return<SavedDraft, Error | DraftChanged> {
  const owner = mailboxSession(accountId);
  const fingerprint = yield* attachmentFingerprint(draft.attachments);
  yield* evaluate(owner.assertActive);
  const { saved, uploaded } = yield* writeDraft(accountId, draft, fingerprint);
  yield* evaluate(owner.assertActive);
  const current = yield* readDraft(accountId, saved.id, !!uploaded);
  yield* evaluate(owner.assertActive);
  if (!current) return yield* new DraftChanged();
  const revision = current.changeKey;
  if (uploaded) {
    yield* verifyUpload(accountId, saved, current, uploaded);
    yield* evaluate(owner.assertActive);
  } else if (saved.changeKey && revision !== saved.changeKey) return yield* new DraftChanged();
  yield* undisturbed(
    Effect.gen(function* () {
      yield* evaluate(owner.assertActive);
      yield* store.setKv(
        savedAttachmentsKey(accountId, saved.id),
        JSON.stringify({ fingerprint, revision }),
      );
    }),
  );
  return {
    draftId: saved.id,
    messageId: saved.id,
    threadId: saved.conversationId ?? undefined,
    revision: revision ?? undefined,
  };
});

export const deleteDraft = (accountId: string, draftId: string, expectRevision?: string) =>
  Effect.gen(function* (): Effect.fn.Return<
    { messageId?: string },
    Error | DraftChanged | GraphError
  > {
    const owner = mailboxSession(accountId);
    // As Outlook's Discard: to Deleted Items, where it can be restored.
    const destinationId = yield* wellKnownId(accountId, "deleteditems");
    yield* evaluate(owner.assertActive);
    const current = yield* readDraft(accountId, draftId);
    yield* evaluate(owner.assertActive);
    if (!current) return {};
    if (expectRevision && current.changeKey !== expectRevision) return yield* new DraftChanged();
    const etag = current["@odata.etag"];
    yield* tellGraph(accountId, `${messagePath(draftId)}/move`, {
      method: "POST",
      body: { destinationId },
      ...(etag ? { headers: { "If-Match": etag } } : {}),
    });
    return { messageId: draftId };
  }).pipe(
    Effect.catchTag(
      "GraphError",
      (error): Effect.Effect<{ messageId: string }, DraftChanged | GraphError> => {
        if (error.status === 412) return Effect.fail(new DraftChanged());
        return isNotFound(error) ? Effect.succeed({ messageId: draftId }) : Effect.fail(error);
      },
    ),
  );

const readDraft = (accountId: string, draftId: string, withFields = false) => {
  const fields = withFields ? ",subject,body,toRecipients,ccRecipients,bccRecipients" : "";
  return Effect.gen(function* (): Effect.fn.Return<DraftMessage | null, Error | GraphError> {
    const message = yield* askGraph(
      answers.draft,
      accountId,
      `${messagePath(draftId)}?$select=id,isDraft,changeKey,parentFolderId${fields}`,
    );
    return (yield* isLiveDraft(accountId, message)) ? message : null;
  }).pipe(
    Effect.catchTag("GraphError", (error) =>
      isNotFound(error) ? Effect.succeed(null) : Effect.fail(error),
    ),
  );
};

export const getDraftVersion = (accountId: string, draftId: string) =>
  Effect.map(readDraft(accountId, draftId), (draft) => draft?.id ?? null);

export const getDraftRevision = (accountId: string, draftId: string) =>
  Effect.map(readDraft(accountId, draftId), (draft) => draft?.changeKey ?? null);

export const findDraftId = (accountId: string, messageId: string) =>
  undisturbed(
    Effect.gen(function* () {
      return (yield* store.getMessageLabelIds(accountId, messageId))?.includes("DRAFT")
        ? messageId
        : null;
    }),
  );
