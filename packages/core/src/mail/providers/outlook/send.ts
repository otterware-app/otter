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

import { fromBase64, toBase64, utf8Encode } from "../../../runtime/bytes.ts";
import { logger, UserError } from "../../../runtime/logger.ts";
import { mailboxSession } from "../../session.ts";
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
import { folderLabel, isSyncedFolder, stillInMailbox, wellKnownId } from "./folders.ts";
import { graph, graphAll, isNotFound, GraphError } from "./graph.ts";
import { messagePath, type ApiMessage } from "./messages.ts";

const INLINE_ATTACHMENT_BYTES = 3 * 1024 * 1024;
const UPLOAD_CHUNK_BYTES = 10 * 320 * 1024;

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

function fields(mail: Omit<OutgoingMail, "inReplyTo" | "references" | "attachments">) {
  return {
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
          body: fields(mail),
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
  return graph<ApiMessage>(accountId, "/me/messages", { method: "POST", body: fields(mail) });
}

async function discard(accountId: string, id: string): Promise<void> {
  await graph(accountId, `${messagePath(id)}/permanentDelete`, { method: "POST" }).catch(() => {});
}

/** `/send`. When its answer is lost, the message tells: sent, still in Drafts, or unknown. */
async function submit(accountId: string, id: string): Promise<void> {
  const owner = mailboxSession(accountId);
  try {
    await graph(accountId, `${messagePath(id)}/send`, { method: "POST", once: true });
  } catch (err) {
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

async function attach(
  accountId: string,
  draftId: string,
  attachments: ComposeAttachment[],
): Promise<void> {
  const owner = mailboxSession(accountId);
  const path = `${messagePath(draftId)}/attachments`;
  for (const attachment of attachments) {
    owner.assertActive();
    const bytes = fromBase64(attachment.base64);
    if (bytes.length <= INLINE_ATTACHMENT_BYTES) {
      await graph(accountId, path, {
        method: "POST",
        body: {
          "@odata.type": "#microsoft.graph.fileAttachment",
          name: attachment.name,
          contentType: attachment.mimeType,
          contentBytes: toBase64(bytes),
        },
      });
      continue;
    }
    const session = await graph<{ uploadUrl: string }>(accountId, `${path}/createUploadSession`, {
      method: "POST",
      body: {
        AttachmentItem: {
          attachmentType: "file",
          name: attachment.name,
          size: bytes.length,
          contentType: attachment.mimeType,
        },
      },
    });
    for (let start = 0; start < bytes.length; start += UPLOAD_CHUNK_BYTES) {
      owner.assertActive();
      const chunk = bytes.subarray(start, start + UPLOAD_CHUNK_BYTES);
      const response = await fetch(session.uploadUrl, {
        method: "PUT",
        headers: {
          "Content-Range": `bytes ${start}-${start + chunk.length - 1}/${bytes.length}`,
        },
        body: chunk.slice(),
      });
      if (!response.ok) {
        throw new UserError(
          `Couldn't upload ${attachment.name} to Outlook (${response.status}).`,
          `Couldn't upload an attachment to Outlook (${response.status}).`,
        );
      }
    }
  }
}

async function syncAttachments(
  accountId: string,
  draftId: string,
  attachments: ComposeAttachment[],
): Promise<void> {
  const owner = mailboxSession(accountId);
  const path = `${messagePath(draftId)}/attachments`;
  const existing = await graphAll<{ id: string; name: string; size: number; isInline?: boolean }>(
    accountId,
    `${path}?$select=id,name,size,isInline`,
  );
  for (const current of existing) {
    if (current.isInline) continue;
    owner.assertActive();
    await graph(accountId, `${path}/${encodeURIComponent(current.id)}`, { method: "DELETE" });
  }
  owner.assertActive();
  await attach(accountId, draftId, attachments);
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
    context?.linkDraft?.(draft.id);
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
  const sent = await send(accountId, mail, sendAt, context);
  const expected = context?.expectRevision ?? context?.savedRevision ?? revision;
  if (owner.current() && revision === expected) {
    try {
      const removed = await deleteDraft(accountId, draftId, expected);
      if (owner.current() && removed.messageId) store.deleteMessage(accountId, removed.messageId);
    } catch (error) {
      if (owner.current()) logger.failure("outlook", "Could not remove a sent draft", error);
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
    once: true,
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

export async function saveDraft(
  accountId: string,
  draft: DraftSave,
): Promise<{ draftId: string; messageId?: string; threadId?: string; revision?: string }> {
  const owner = mailboxSession(accountId);
  const key = `outlookDraftAttachments:${accountId}:${draft.draftId ?? ""}`;
  const fingerprint = await attachmentFingerprint(draft.attachments);
  owner.assertActive();
  let saved: ApiMessage | null = null;
  let beforeRevision: string | null = null;
  if (draft.draftId) {
    try {
      const current = await graph<ApiMessage>(
        accountId,
        `${messagePath(draft.draftId)}?$select=id,isDraft,changeKey,parentFolderId`,
      );
      const live = await isLiveDraft(accountId, current);
      owner.assertActive();
      beforeRevision = live ? (current.changeKey ?? current.id) : null;
      if (draft.expectRevision && draft.expectRevision !== beforeRevision) throw new DraftChanged();
      if (live) {
        saved = await graph<ApiMessage>(accountId, messagePath(draft.draftId), {
          method: "PATCH",
          body: fields(draft),
          ...(draft.expectRevision && current["@odata.etag"]
            ? { headers: { "If-Match": current["@odata.etag"] } }
            : {}),
        });
      }
    } catch (err) {
      if (err instanceof GraphError && err.status === 412) throw new DraftChanged();
      if (!isNotFound(err)) throw err;
    }
  }

  owner.assertActive();
  if (saved) {
    let prior: { fingerprint?: string; revision?: string } = {};
    try {
      prior = JSON.parse(store.getKv(key) || "{}");
    } catch {
      /* First save of an existing draft. */
    }
    if (prior.fingerprint !== fingerprint || prior.revision !== beforeRevision) {
      await syncAttachments(accountId, saved.id, draft.attachments ?? []);
    }
  } else {
    const replyTo = await repliedTo(accountId, undefined, draft.threadId);
    owner.assertActive();
    saved = await createDraft(accountId, draft, replyTo);
    owner.assertActive();
    try {
      if (draft.attachments?.length) await attach(accountId, saved.id, draft.attachments);
    } catch (err) {
      if (owner.current()) await discard(accountId, saved.id);
      throw err;
    }
  }
  owner.assertActive();
  const revision = await getDraftRevision(accountId, saved.id);
  owner.assertActive();
  store.setKv(
    `outlookDraftAttachments:${accountId}:${saved.id}`,
    JSON.stringify({ fingerprint, revision }),
  );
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
    if (!current || (expectRevision && current.changeKey !== expectRevision)) return {};
    await graph(accountId, `${messagePath(draftId)}/move`, {
      method: "POST",
      body: { destinationId },
      ...(current["@odata.etag"] ? { headers: { "If-Match": current["@odata.etag"] } } : {}),
    });
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
  return { messageId: draftId };
}

async function readDraft(accountId: string, draftId: string): Promise<ApiMessage | null> {
  try {
    const message = await graph<ApiMessage>(
      accountId,
      `${messagePath(draftId)}?$select=id,isDraft,changeKey,parentFolderId`,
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

export async function findDraftId(
  accountId: string,
  messageId: string,
  threadId?: string,
): Promise<string | null> {
  if (store.getMessageLabelIds(accountId, messageId)?.includes("DRAFT")) return messageId;
  if (!threadId) return null;
  const draft = store
    .getThreadMessages(accountId, threadId)
    .filter((m) => m.labelIds.includes("DRAFT"))
    .sort((a, b) => b.date - a.date)[0];
  return draft?.id ?? null;
}
