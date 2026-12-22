import * as Effect from "effect/Effect";
import { isAccountId } from "@otter/runtime/connections/account-store";
import { UserError } from "@otter/runtime/logger";
import { runs } from "@otter/runtime/modules";
import { captureMailActivity } from "./activity.ts";
import { getAttachmentBytes } from "./storage/attachment-cache.ts";
import { getMessageDetail, getMessageSubject } from "./storage/reading.ts";

type Selection = { accountId: string; messageId: string };

function unavailable() {
  return new UserError("This email is no longer available. Reopen it and try again.");
}

function mailbox(accountId: string) {
  const active = runs("mail") && isAccountId(accountId) && captureMailActivity(accountId);
  if (!active) throw unavailable();
  return active;
}

export async function selectedSubject({ accountId, messageId }: Selection) {
  mailbox(accountId);
  const subject = getMessageSubject(accountId, messageId);
  if (subject === undefined) throw unavailable();
  return subject;
}

export async function selectedMessageLink(selection: Selection) {
  await selectedSubject(selection);
  const { accountId, messageId } = selection;
  // This address also opens in versions installed before the /mail route.
  return `https://mail.otterware.app/${encodeURIComponent(accountId)}/INBOX/${encodeURIComponent(messageId)}`;
}

// Capture the mailbox before the destination service checks its own permissions.
export function selectMailFile({
  accountId,
  messageId,
  attachmentId,
}: Selection & { attachmentId?: string }) {
  const owner = mailbox(accountId);
  return async () => {
    owner.assertActive();
    const message = getMessageDetail(accountId, messageId);
    if (!message) throw unavailable();
    const { subject, bodyHtml, bodyText } = message;
    if (attachmentId === undefined) return { subject, bodyHtml, bodyText };
    const part = message.attachments.find((item) => item.id === attachmentId);
    if (!part || !attachmentId) throw new UserError("That attachment isn't on this email.");
    const bytes = await Effect.runPromise(getAttachmentBytes(accountId, messageId, attachmentId));
    owner.assertActive();
    return {
      subject,
      attachment: {
        filename: part.filename || "attachment",
        mimeType: part.mimeType || "application/octet-stream",
        bytes,
      },
    };
  };
}

export async function selectedAttachmentBytes(selection: Selection & { attachmentId: string }) {
  const { attachment } = await selectMailFile(selection)();
  if (!attachment) throw unavailable();
  return attachment.bytes;
}
