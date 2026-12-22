import type { MessageDetail, MessageSummary } from "@otter/contracts/mail-model";
import { parseAddressEntry } from "@otter/shared/mail-address";
import { fromBase64, utf8Decode } from "@otter/shared/bytes";

export interface MimePart {
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string; attachmentId?: string; size?: number };
  parts?: MimePart[];
}

function decodeBase64url(data: string): string {
  return utf8Decode(fromBase64(data));
}

export type GmailMessage = {
  id: string;
  threadId: string;
  labelIds?: string[];
  snippet?: string;
  internalDate?: string;
  payload?: MimePart;
};

export function headerValue(msg: GmailMessage, name: string): string {
  return header(msg.payload?.headers, name);
}

function header(headers: MimePart["headers"], name: string) {
  const lower = name.toLowerCase();
  return headers?.find((h) => h.name.toLowerCase() === lower)?.value ?? "";
}

export function mapMessageSummary(msg: GmailMessage): MessageSummary {
  const from = parseAddressEntry(headerValue(msg, "From").replace(/[\r\n]+/g, " "));
  const labelIds = msg.labelIds ?? [];
  return {
    id: msg.id,
    threadId: msg.threadId,
    fromName: from.name || from.email,
    fromEmail: from.email,
    to: headerValue(msg, "To"),
    cc: headerValue(msg, "Cc") || undefined,
    subject: headerValue(msg, "Subject"),
    snippet: msg.snippet ?? "",
    date: msg.internalDate ? Number.parseInt(msg.internalDate, 10) : 0,
    unread: labelIds.includes("UNREAD"),
    starred: labelIds.includes("STARRED"),
    labelIds,
    // Metadata omits parts. A full read replaces this estimate.
    hasAttachments: msg.payload?.mimeType === "multipart/mixed",
    messageIdHeader: headerValue(msg, "Message-ID") || undefined,
    referencesHeader: headerValue(msg, "References") || undefined,
  };
}

type Content = Pick<MessageDetail, "bodyText" | "bodyHtml" | "attachments">;

function readPart(part: MimePart, content: Content) {
  const { filename, mimeType = "", body } = part;
  if (filename && body?.attachmentId) {
    content.attachments.push({
      id: body.attachmentId,
      filename,
      mimeType,
      size: body.size ?? 0,
      contentId: header(part.headers, "Content-ID").replace(/^<|>$/g, "") || undefined,
    });
    return;
  }
  if (body?.data) {
    if (mimeType === "text/html") content.bodyHtml ??= decodeBase64url(body.data);
    if (mimeType === "text/plain") content.bodyText ??= decodeBase64url(body.data);
  }
  for (const child of part.parts ?? []) readPart(child, content);
}

export function detailOf(msg: GmailMessage): MessageDetail {
  const content: Content = { bodyHtml: null, bodyText: null, attachments: [] };
  if (msg.payload) readPart(msg.payload, content);
  return {
    ...mapMessageSummary(msg),
    ...content,
    bcc: headerValue(msg, "Bcc") || undefined,
    replyTo: headerValue(msg, "Reply-To") || undefined,
    hasAttachments: content.attachments.length > 0,
  };
}
