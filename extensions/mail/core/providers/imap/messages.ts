import { parseMessage } from "../../protocols/mime.ts";
import * as Effect from "effect/Effect";
import { utf8Encode } from "@otter/shared/bytes";
import {
  type BodyStructure,
  type FetchedMessage,
  type FetchQuery,
  type ImapAddress,
  type ParsedMessage,
} from "../../protocols/index.ts";
import type { MessageDetail, MessageSummary } from "@otter/contracts/mail-model";
import { labelsFor, messageId, type Folder } from "./folders.ts";

const SNIPPET_BYTES = 1024;

export const DELIVERY_HEADERS = ["Original-Recipient", "Delivered-To", "X-Original-To"];

export const SUMMARY_QUERY: FetchQuery = {
  flags: true,
  envelope: true,
  bodyStructure: true,
  internalDate: true,
  headers: ["References", ...DELIVERY_HEADERS],
  textStart: SNIPPET_BYTES,
};

/**
 * Each header's topmost only: lower ones are earlier hops. iCloud stamps Original-Recipient on
 * each delivered copy (a message Bcc'd to a second address arrives twice, alike but for it);
 * Postfix puts the mailbox's own address in Delivered-To and the alias in X-Original-To.
 */
export function deliveryAddressesOf(headers: Record<string, string> | undefined): string[] {
  const addresses = DELIVERY_HEADERS.flatMap((name) => {
    const value = headers?.[name.toLowerCase()]?.replace(/^\s*rfc822\s*;/i, "");
    const address = value?.match(/[^\s<>;,"]+@[^\s<>;,"]+/)?.[0];
    return address ? [address.toLowerCase()] : [];
  });
  return [...new Set(addresses)];
}

export function formatAddresses(addresses: ImapAddress[]): string {
  return addresses
    .map(({ name, address }) => {
      if (!name || name === address) return address;
      return /[",]/.test(name)
        ? `"${name.replace(/"/g, '\\"')}" <${address}>`
        : `${name} <${address}>`;
    })
    .join(", ");
}

const firstId = (value: string | null | undefined): string | null =>
  value?.match(/<[^<>\s]+>/)?.[0] ?? null;

export function baseSubject(subject: string): string {
  let text = subject.replace(/\s+/g, " ").trim().toLowerCase();
  for (;;) {
    const next = text.replace(/^(re|fwd?|aw|wg|sv|vs|antw|tr|rif|odp)(\[\d+\])?\s*:\s*/, "");
    if (next === text) return text;
    text = next;
  }
}

function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0");
}

/**
 * A conversation is its root message (the first of References, else
 * In-Reply-To, else the message itself) and its subject, Re: and all
 * stripped: `<subject hash>.<root id without brackets>`. The subject is part
 * of it because References is the sender's to write: naming someone else's
 * Message-ID alone mustn't pull a message into their conversation (and have
 * it reported as junk along with it).
 */
export function threadIdOf(
  references: string | undefined,
  inReplyTo: string | null | undefined,
  ownId: string | null | undefined,
  subject: string,
): string | null {
  const root = firstId(references) ?? firstId(inReplyTo) ?? firstId(ownId);
  return root ? `${hash(baseSubject(subject))}.${root.slice(1, -1)}` : null;
}

export const referencesFor = (threadId: string | undefined): string | undefined => {
  const root = /^[\da-f]{8}\.(.+@.+)$/.exec(threadId ?? "")?.[1];
  return root ? `<${root}>` : undefined;
};

function hasAttachments(node: BodyStructure | undefined): boolean {
  if (!node) return false;
  if (node.childNodes.length > 0 && !node.type.startsWith("message/")) {
    return node.childNodes.some(hasAttachments);
  }
  return node.disposition === "attachment" || (!!node.filename && node.disposition !== "inline");
}

/** A part without a name: an invitation's calendar part is the .ics every client calls it. */
export function attachmentName(
  a: { filename?: string | null; mimeType: string },
  i: number,
): string {
  return a.filename || (/^text\/calendar/i.test(a.mimeType) ? "invite.ics" : `attachment-${i + 1}`);
}

export function snippetOf(parsed: Pick<ParsedMessage, "text" | "html">): string {
  const text = parsed.text ?? htmlText(parsed.html ?? "");
  return text.replace(/\s+/g, " ").trim().slice(0, 200);
}

function htmlText(html: string): string {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

const snippetFromStart = Effect.fnUntraced(function* (
  structure: BodyStructure | undefined,
  start: Uint8Array,
) {
  if (!structure || start.length === 0) return "";
  const params = Object.entries(structure.parameters)
    .map(([key, value]) => `; ${key}="${value.replace(/["\\\r\n]/g, "")}"`)
    .join("");
  const head = [`Content-Type: ${structure.type}${params}`];
  if (structure.encoding) head.push(`Content-Transfer-Encoding: ${structure.encoding}`);
  const header = utf8Encode(`${head.join("\r\n")}\r\n\r\n`);
  const source = new Uint8Array(header.length + start.length);
  source.set(header);
  source.set(start, header.length);
  return yield* parseMessage(source).pipe(
    Effect.map(snippetOf),
    Effect.orElseSucceed(() => ""),
  );
});

export const toSummary = Effect.fnUntraced(function* (
  folder: Folder,
  uidValidity: number,
  message: FetchedMessage,
): Effect.fn.Return<MessageSummary, Error> {
  const envelope = message.envelope;
  const id = messageId(uidValidity, message.uid, folder.path);
  const labelIds = labelsFor(folder, message.flags ?? []);
  const from = envelope?.from[0] ?? envelope?.sender[0];
  const references = message.headers?.references;
  return {
    id,
    threadId:
      threadIdOf(references, envelope?.inReplyTo, envelope?.messageId, envelope?.subject ?? "") ??
      id,
    fromName: from?.name ?? "",
    fromEmail: from?.address ?? "",
    to: formatAddresses(envelope?.to ?? []),
    cc: formatAddresses(envelope?.cc ?? []) || undefined,
    subject: envelope?.subject ?? "",
    snippet: yield* snippetFromStart(message.bodyStructure, message.textStart ?? new Uint8Array()),
    date: (message.internalDate ?? envelope?.date)?.getTime() ?? 0,
    unread: labelIds.includes("UNREAD"),
    starred: labelIds.includes("STARRED"),
    labelIds,
    hasAttachments: hasAttachments(message.bodyStructure),
    messageIdHeader: envelope?.messageId ?? undefined,
    referencesHeader: references || undefined,
    deliveredTo: deliveryAddressesOf(message.headers),
  };
});

export const DETAIL_QUERY: FetchQuery = { ...SUMMARY_QUERY, textStart: undefined, source: true };

export const toDetail = Effect.fnUntraced(function* (
  folder: Folder,
  uidValidity: number,
  message: FetchedMessage,
): Effect.fn.Return<MessageDetail, Error> {
  const summary = yield* toSummary(folder, uidValidity, message);
  const parsed = yield* parseMessage(message.source ?? new Uint8Array());
  const attachments = parsed.attachments.map((a, i) => ({
    id: String(i),
    filename: attachmentName(a, i),
    mimeType: a.mimeType,
    size: a.bytes.length,
    contentId: a.contentId ?? undefined,
  }));
  return {
    ...summary,
    snippet: snippetOf(parsed) || summary.snippet,
    bcc: formatAddresses(message.envelope?.bcc ?? []) || undefined,
    replyTo: formatAddresses(message.envelope?.replyTo ?? []) || undefined,
    bodyHtml: parsed.html,
    bodyText: parsed.text,
    hasAttachments: attachments.length > 0,
    attachments,
  };
});
