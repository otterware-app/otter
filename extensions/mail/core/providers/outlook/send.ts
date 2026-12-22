/**
 * Sending and drafts through Graph. Everything sent starts as a draft: a
 * reply is made with `createReply` on the message it answers, so Outlook
 * keeps it in the conversation, then gets the composer's recipients, subject
 * and body (the quote included) and its attachments, and is sent. With
 * immutable ids the sent message keeps the submission's id in Sent Items.
 *
 * Graph's send action takes an id, without an atomic revision check. The
 * shared, editable draft must never be the message submitted by id.
 */

import { toBase64, utf8Encode } from "@otter/shared/bytes";
import { logger, UserError } from "@otter/runtime/logger";
import { sharedMailbox } from "@otter/runtime/connections/account-store";
import { mailboxSession } from "@otter/runtime/connections/session";
import * as store from "../../storage/mail-store.ts";
import { attachmentFingerprint, splitAddressList } from "../../outgoing.ts";
import type { ComposeAttachment } from "@otter/contracts/mail-model";
import {
  DraftChanged,
  SendUncertain,
  type DraftSave,
  type OutgoingMail,
  type ScheduleOutcome,
  type SubmissionContext,
} from "../provider.ts";
import { attach, draftFiles, verifyUpload, type Uploaded } from "./draft-files.ts";
import { folderLabel, isSyncedFolder, stillInMailbox, wellKnownId } from "./folders.ts";
import { graph, isNotFound, GraphError } from "@otter/runtime/connections/graph";
import { messagePath, type ApiMessage } from "./messages.ts";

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

async function messageByHeader(accountId: string, header: string): Promise<string | null> {
  const filter = encodeURIComponent(`internetMessageId eq '${header.replace(/'/g, "''")}'`);
  const found = await graph<{ value?: { id: string }[] }>(
    accountId,
    `/me/messages?$filter=${filter}&$select=id&$top=1`,
  );
  return found.value?.[0]?.id ?? null;
}

async function repliedTo(
  accountId: string,
  inReplyTo: string | undefined,
  threadId: string | undefined,
): Promise<string | null> {
  if (inReplyTo) {
    const id = await messageByHeader(accountId, inReplyTo);
    if (id) return id;
  }
  if (!threadId) return null;
  const latest = store
    .getThreadMessages(accountId, threadId)
    .filter((m) => !m.labelIds.includes("DRAFT"))
    .sort((a, b) => b.date - a.date)[0];
  return latest?.id ?? null;
}

async function createDraft(
  accountId: string,
  mail: Omit<OutgoingMail, "inReplyTo" | "references" | "attachments">,
  replyTo: string | null,
): Promise<ApiMessage> {
  const owner = mailboxSession(accountId);
  if (replyTo) {
    try {
      const draft = await graph<ApiMessage>(accountId, `${messagePath(replyTo)}/createReply`, {
        method: "POST",
      });
      owner.assertActive();
      try {
        return await graph<ApiMessage>(accountId, messagePath(draft.id), {
          method: "PATCH",
          body: fields(accountId, mail),
        });
      } catch (err) {
        if (owner.current()) await discard(accountId, draft.id);
        throw err;
      }
    } catch (err) {
      if (!isNotFound(err)) throw err;
    }
  }
  owner.assertActive();
  return graph<ApiMessage>(accountId, "/me/messages", {
    method: "POST",
    body: fields(accountId, mail),
  });
}

async function discard(accountId: string, id: string): Promise<void> {
  await graph(accountId, `${messagePath(id)}/permanentDelete`, { method: "POST" }).catch(() => {});
}

/** `/send`. When its answer is lost, the message tells: sent, still in Drafts, or unknown. */
async function submit(accountId: string, id: string): Promise<void> {
  const owner = mailboxSession(accountId);
  try {
    await graph(accountId, `${messagePath(id)}/send`, {
      method: "POST",
      onUncertain: (cause) => new SendUncertain({ cause }),
    });
  } catch (err) {
    if (err instanceof GraphError && err.status === 403 && sharedMailbox(accountId))
      throw new UserError(
        `Exchange refused to send from ${accountId}. Ask your administrator for Send As or Send on Behalf permission.`,
      );
    if (!(err instanceof SendUncertain) || !owner.current()) throw err;
    const message = await graph<ApiMessage>(
      accountId,
      `${messagePath(id)}?$select=id,isDraft,parentFolderId`,
    ).catch(() => null);
    if (message?.isDraft === false) return;
    if (!owner.current() || !message?.parentFolderId || message.isDraft !== true) throw err;
    const drafts = await wellKnownId(accountId, "drafts").catch(() => null);
    if (message.parentFolderId === drafts) throw err.cause;
    throw err;
  }
}

async function syncAttachments(
  accountId: string,
  saved: ApiMessage,
  attachments: ComposeAttachment[],
): Promise<Uploaded[] | undefined> {
  const owner = mailboxSession(accountId);
  const path = `${messagePath(saved.id)}/attachments`;
  const remove = await draftFiles(accountId, saved.id);
  if (!remove.length && !attachments.length) return;
  owner.assertActive();
  if (saved.changeKey && (await getDraftRevision(accountId, saved.id)) !== saved.changeKey)
    throw new DraftChanged();
  for (const current of remove) {
    owner.assertActive();
    await graph(accountId, `${path}/${encodeURIComponent(current.id)}`, { method: "DELETE" });
  }
  owner.assertActive();
  return attach(accountId, saved.id, attachments);
}

/**
 * Has Exchange send a draft at `sendAt`: PidTagDeferredSendTime, a MAPI
 * property Graph has no field for. After `/send` Exchange holds the message,
 * locked against edits and moves, and sends it then, with Otter closed.
 * It waits in the Outbox, which isn't synced, rather than in Drafts, where it
 * would show as a draft nobody can edit. It keeps its id, then in Sent Items.
 */
async function hold(accountId: string, id: string, sendAt: number): Promise<void> {
  const owner = mailboxSession(accountId);
  await graph(accountId, messagePath(id), {
    method: "PATCH",
    body: {
      singleValueExtendedProperties: [
        { id: "SystemTime 0x3FEF", value: new Date(sendAt).toISOString() },
      ],
    },
  });
  owner.assertActive();
  await graph(accountId, `${messagePath(id)}/move`, {
    method: "POST",
    body: { destinationId: "outbox" },
  });
}

export async function send(
  accountId: string,
  mail: OutgoingMail,
  sendAt?: number,
  context?: SubmissionContext,
): Promise<{ messageId: string }> {
  if (recipients(mail.to).length + recipients(mail.cc).length + recipients(mail.bcc).length === 0) {
    throw new Error("Add at least one recipient.");
  }
  const owner = mailboxSession(accountId);
  const replyTo = await repliedTo(accountId, mail.inReplyTo, mail.threadId);
  owner.assertActive();
  const draft = await createDraft(accountId, mail, replyTo);
  owner.assertActive();
  try {
    context?.linkDraft?.(draft.id, context.savedRevision);
    if (mail.attachments?.length) await attach(accountId, draft.id, mail.attachments);
    owner.assertActive();
    if (sendAt !== undefined) await hold(accountId, draft.id, sendAt);
    owner.assertActive();
    await submit(accountId, draft.id);
  } catch (err) {
    if (err instanceof SendUncertain)
      throw new SendUncertain({ cause: err.cause, draftId: draft.id });
    if (owner.current()) await discard(accountId, draft.id);
    throw err;
  }
  return { messageId: draft.id };
}

export async function sendDraft(
  accountId: string,
  draftId: string,
  mail: OutgoingMail,
  context?: SubmissionContext,
  sendAt?: number,
): Promise<{ messageId: string }> {
  const owner = mailboxSession(accountId);
  const revision = await getDraftRevision(accountId, draftId);
  owner.assertActive();
  if (!revision || (context?.expectRevision && context.expectRevision !== revision))
    throw new UserError(
      "This draft changed or was removed. Check Drafts and Sent before sending again.",
    );
  const expected = context?.expectRevision ?? context?.savedRevision ?? revision;
  const sent = await send(accountId, mail, sendAt, { ...context, savedRevision: expected });
  if (owner.current() && revision === expected) {
    try {
      const removed = await deleteDraft(accountId, draftId, expected);
      if (owner.current() && removed.messageId) store.deleteMessage(accountId, removed.messageId);
    } catch (error) {
      if (owner.current() && !(error instanceof DraftChanged))
        logger.failure("outlook", "Could not remove a sent draft", error);
    }
  }
  return sent;
}

export async function scheduleSend(
  accountId: string,
  mail: OutgoingMail,
  sendAt: number,
  draftId?: string,
  context?: SubmissionContext,
): Promise<{ messageId: string }> {
  return draftId
    ? sendDraft(accountId, draftId, mail, context, sendAt)
    : send(accountId, mail, sendAt, context);
}

/**
 * Deleting a held message is what cancels it (Exchange won't move or edit
 * it). Then the message says which won: still a draft, cancelled, and purged
 * so it doesn't sit in Deleted Items beside the restored draft; or sent, and
 * put back in Sent Items.
 */
export async function cancelScheduledSend(accountId: string, id: string): Promise<ScheduleOutcome> {
  const owner = mailboxSession(accountId);
  try {
    await graph(accountId, messagePath(id), { method: "DELETE" });
    owner.assertActive();
    const message = await graph<ApiMessage>(accountId, `${messagePath(id)}?$select=id,isDraft`);
    owner.assertActive();
    if (message.isDraft === false) {
      await graph(accountId, `${messagePath(id)}/move`, {
        method: "POST",
        body: { destinationId: "sentitems" },
      });
      return "sent";
    }
    if (message.isDraft !== true) throw new SendUncertain();
    await graph(accountId, `${messagePath(id)}/permanentDelete`, { method: "POST" });
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
  return "cancelled";
}

export async function sendRaw(accountId: string, raw: string): Promise<void> {
  await graph(accountId, "/me/sendMail", {
    method: "POST",
    onUncertain: (cause) => new SendUncertain({ cause }),
    body: toBase64(utf8Encode(raw)),
    contentType: "text/plain",
  });
}

/** A draft still being written: not discarded to Deleted Items, nor deleted from there. */
async function isLiveDraft(accountId: string, message: ApiMessage): Promise<boolean> {
  const folder = message.parentFolderId;
  if (message.isDraft !== true) return false;
  if (folderLabel(accountId, folder) === "TRASH" || !isSyncedFolder(accountId, folder))
    return false;
  return (await stillInMailbox(accountId, folder)) && folderLabel(accountId, folder) !== "TRASH";
}

type ExistingDraft = DraftSave & { draftId: string };

const isConflict = (err: unknown) => err instanceof GraphError && err.status === 412;

async function liveRevision(accountId: string, message: ApiMessage): Promise<string | null> {
  return (await isLiveDraft(accountId, message)) ? (message.changeKey ?? message.id) : null;
}

async function patchDraft(
  accountId: string,
  draft: ExistingDraft,
  current: ApiMessage,
): Promise<ApiMessage> {
  const etag = draft.expectRevision && current["@odata.etag"];
  return graph<ApiMessage>(accountId, messagePath(draft.draftId), {
    method: "PATCH",
    body: fields(accountId, draft),
    ...(etag ? { headers: { "If-Match": etag } } : {}),
  });
}

async function updateLiveDraft(
  accountId: string,
  draft: ExistingDraft,
): Promise<{ saved: ApiMessage; replacedRevision: string } | null> {
  const owner = mailboxSession(accountId);
  const { draftId, expectRevision } = draft;
  try {
    const current = await graph<ApiMessage>(
      accountId,
      `${messagePath(draftId)}?$select=id,isDraft,changeKey,parentFolderId`,
    );
    const revision = await liveRevision(accountId, current);
    owner.assertActive();
    if (expectRevision && expectRevision !== revision) throw new DraftChanged();
    if (revision === null) return null;
    return { saved: await patchDraft(accountId, draft, current), replacedRevision: revision };
  } catch (err) {
    const removed = isNotFound(err);
    if (isConflict(err) || (removed && expectRevision)) throw new DraftChanged();
    if (!removed) throw err;
    return null;
  }
}

const savedAttachmentsKey = (accountId: string, draftId: string) =>
  `outlookDraftAttachments:${accountId}:${draftId}`;

function savedAttachments(
  accountId: string,
  draftId: string,
): { fingerprint?: string; revision?: string } {
  try {
    return JSON.parse(store.getKv(savedAttachmentsKey(accountId, draftId)) || "{}");
  } catch {
    return {};
  }
}

async function writeDraft(
  accountId: string,
  draft: DraftSave,
  fingerprint: string,
): Promise<{ saved: ApiMessage; uploaded?: Uploaded[] }> {
  const owner = mailboxSession(accountId);
  const { draftId, attachments = [] } = draft;
  const updated = draftId ? await updateLiveDraft(accountId, { ...draft, draftId }) : null;
  owner.assertActive();
  if (updated) {
    const { saved, replacedRevision } = updated;
    const before = savedAttachments(accountId, draftId!);
    if (before.fingerprint === fingerprint && before.revision === replacedRevision)
      return { saved };
    return { saved, uploaded: await syncAttachments(accountId, saved, attachments) };
  }
  const replyTo = await repliedTo(accountId, undefined, draft.threadId);
  owner.assertActive();
  const saved = await createDraft(accountId, draft, replyTo);
  owner.assertActive();
  if (!attachments.length) return { saved };
  try {
    return { saved, uploaded: await attach(accountId, saved.id, attachments) };
  } catch (err) {
    if (owner.current()) await discard(accountId, saved.id);
    throw err;
  }
}

export async function saveDraft(
  accountId: string,
  draft: DraftSave,
): Promise<{ draftId: string; messageId?: string; threadId?: string; revision?: string }> {
  const owner = mailboxSession(accountId);
  const fingerprint = await attachmentFingerprint(draft.attachments);
  owner.assertActive();
  const { saved, uploaded } = await writeDraft(accountId, draft, fingerprint);
  owner.assertActive();
  const current = await readDraft(accountId, saved.id, !!uploaded);
  owner.assertActive();
  if (!current) throw new DraftChanged();
  const revision = current.changeKey;
  if (uploaded) {
    await verifyUpload(accountId, saved, current, uploaded);
    owner.assertActive();
  } else if (saved.changeKey && revision !== saved.changeKey) throw new DraftChanged();
  store.setKv(savedAttachmentsKey(accountId, saved.id), JSON.stringify({ fingerprint, revision }));
  return {
    draftId: saved.id,
    messageId: saved.id,
    threadId: saved.conversationId,
    revision: revision ?? undefined,
  };
}

export async function deleteDraft(
  accountId: string,
  draftId: string,
  expectRevision?: string,
): Promise<{ messageId?: string }> {
  const owner = mailboxSession(accountId);
  // As Outlook's Discard: to Deleted Items, where it can be restored.
  try {
    const destinationId = await wellKnownId(accountId, "deleteditems");
    owner.assertActive();
    const current = await readDraft(accountId, draftId);
    owner.assertActive();
    if (!current) return {};
    if (expectRevision && current.changeKey !== expectRevision) throw new DraftChanged();
    await graph(accountId, `${messagePath(draftId)}/move`, {
      method: "POST",
      body: { destinationId },
      ...(current["@odata.etag"] ? { headers: { "If-Match": current["@odata.etag"] } } : {}),
    });
  } catch (err) {
    if (isConflict(err)) throw new DraftChanged();
    if (!isNotFound(err)) throw err;
  }
  return { messageId: draftId };
}

async function readDraft(
  accountId: string,
  draftId: string,
  withFields = false,
): Promise<ApiMessage | null> {
  const fields = withFields ? ",subject,body,toRecipients,ccRecipients,bccRecipients" : "";
  try {
    const message = await graph<ApiMessage>(
      accountId,
      `${messagePath(draftId)}?$select=id,isDraft,changeKey,parentFolderId${fields}`,
    );
    return (await isLiveDraft(accountId, message)) ? message : null;
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
}

export async function getDraftVersion(accountId: string, draftId: string): Promise<string | null> {
  return (await readDraft(accountId, draftId))?.id ?? null;
}

export async function getDraftRevision(accountId: string, draftId: string): Promise<string | null> {
  return (await readDraft(accountId, draftId))?.changeKey ?? null;
}

export async function findDraftId(accountId: string, messageId: string): Promise<string | null> {
  return store.getMessageLabelIds(accountId, messageId)?.includes("DRAFT") ? messageId : null;
}
