import { parseMessage } from "../../protocols/index.ts";
import { getMessageLabelIds } from "../../storage/mail-store.ts";
import type { MessageDetail, MessageSummary } from "@otter/contracts/mail-model";
import { attachmentName, formatAddresses, snippetOf } from "../imap/messages.ts";
import type { Lane, Opened } from "../provider.ts";
import { labelsFor, stillInMailbox } from "./folders.ts";
import {
  batchError,
  graph,
  graphBatch,
  graphBytes,
  GraphError,
  type GraphInit,
  isAccessDenied,
  isNotFound,
  ok,
} from "@otter/runtime/connections/graph";

export const SUMMARY_FIELDS = [
  "id",
  "conversationId",
  "subject",
  "bodyPreview",
  "from",
  "sender",
  "toRecipients",
  "receivedDateTime",
  "lastModifiedDateTime",
  "createdDateTime",
  "sentDateTime",
  "isRead",
  "isDraft",
  "flag",
  "importance",
  "categories",
  "hasAttachments",
  "parentFolderId",
  "internetMessageId",
  "changeKey",
].join(",");

type Recipient = { emailAddress?: { name?: string; address?: string } };

export type ApiMessage = {
  id: string;
  conversationId?: string;
  changeKey?: string;
  "@odata.etag"?: string;
  subject?: string | null;
  body?: { content?: string };
  bodyPreview?: string;
  from?: Recipient | null;
  sender?: Recipient | null;
  toRecipients?: Recipient[];
  ccRecipients?: Recipient[];
  bccRecipients?: Recipient[];
  replyTo?: Recipient[];
  receivedDateTime?: string;
  lastModifiedDateTime?: string;
  createdDateTime?: string;
  sentDateTime?: string | null;
  isRead?: boolean;
  isDraft?: boolean;
  flag?: { flagStatus?: string } | null;
  importance?: string;
  categories?: string[];
  hasAttachments?: boolean;
  parentFolderId?: string;
  internetMessageId?: string | null;
  internetMessageHeaders?: { name: string; value: string }[];
  "@removed"?: { reason?: string };
};

const addresses = (recipients: Recipient[] | undefined) =>
  formatAddresses(
    (recipients ?? [])
      .filter((r) => r.emailAddress?.address)
      .map((r) => ({ name: r.emailAddress?.name ?? "", address: r.emailAddress!.address! })),
  );

export function toSummary(accountId: string, message: ApiMessage): MessageSummary {
  const from = (message.from ?? message.sender)?.emailAddress;
  const labelIds = labelsFor(accountId, message);
  const when = labelIds.includes("DRAFT")
    ? (message.lastModifiedDateTime ??
      message.createdDateTime ??
      message.receivedDateTime ??
      message.sentDateTime)
    : message.receivedDateTime;
  return {
    id: message.id,
    threadId: message.conversationId || message.id,
    fromName: from?.name && from.name !== from.address ? from.name : "",
    fromEmail: from?.address?.includes("@")
      ? from.address
      : message.isDraft || from?.address
        ? accountId
        : "",
    to: addresses(message.toRecipients),
    subject: message.subject ?? "",
    snippet: (message.bodyPreview ?? "").replace(/\s+/g, " ").trim().slice(0, 200),
    date: when ? Date.parse(when) : 0,
    unread: labelIds.includes("UNREAD"),
    starred: labelIds.includes("STARRED"),
    labelIds,
    hasAttachments: message.hasAttachments === true,
    messageIdHeader: message.internetMessageId ?? undefined,
    draftRevision: message.isDraft ? message.changeKey : undefined,
  };
}

export const messagePath = (id: string) => `/me/messages/${encodeURIComponent(id)}`;

/**
 * Messages by id; those gone are left out. Sync (`readable`) leaves out those
 * this sign-in may not read too (moved into a locked folder, say); a write
 * must not, or it would seem done while Outlook kept the message as it was.
 */
export async function getApiMessages(
  accountId: string,
  ids: string[],
  fields = SUMMARY_FIELDS,
  readable = false,
): Promise<ApiMessage[]> {
  const answers = await graphBatch(
    accountId,
    ids.map((id) => ({ method: "GET", url: `${messagePath(id)}?$select=${fields}` })),
  );
  const messages: ApiMessage[] = [];
  for (const answer of answers) {
    if (ok(answer)) messages.push(answer.body as ApiMessage);
    else if (answer && answer.status !== 404) {
      const err = batchError(answer);
      if (!readable || !isAccessDenied(err)) throw err;
    }
  }
  return messages;
}

export async function findApiMessages(
  accountId: string,
  ids: string[],
): Promise<{ found: ApiMessage[]; gone: string[] }> {
  const answers = await graphBatch(
    accountId,
    ids.map((id) => ({ method: "GET", url: `${messagePath(id)}?$select=${SUMMARY_FIELDS}` })),
  );
  const found: ApiMessage[] = [];
  const gone: string[] = [];
  answers.forEach((answer, i) => {
    if (ok(answer)) found.push(answer.body as ApiMessage);
    else if (answer?.status === 404) gone.push(ids[i]!);
    else if (!answer || !isAccessDenied(batchError(answer))) {
      throw answer ? batchError(answer) : new Error("Outlook didn't answer for a message.");
    }
  });
  return { found, gone };
}

/** `$search` ignores the immutable-id preference: its results carry regular ids, which change on a move. */
export const REGULAR_ID_PREFIXES = ["AAMk", "AQMk"];
export const isRegularId = (id: string) => REGULAR_ID_PREFIXES.some((p) => id.startsWith(p));

export async function toImmutableIds(
  accountId: string,
  ids: string[],
): Promise<Map<string, string>> {
  const immutable = new Map<string, string>();
  for (let start = 0; start < ids.length; start += 1000) {
    const answer = await graph<{ value?: { sourceId: string; targetId?: string }[] }>(
      accountId,
      "/me/translateExchangeIds",
      {
        method: "POST",
        body: {
          inputIds: ids.slice(start, start + 1000),
          sourceIdType: "restId",
          targetIdType: "restImmutableEntryId",
        },
      },
    );
    for (const { sourceId, targetId } of answer.value ?? []) {
      if (targetId) immutable.set(sourceId, targetId);
    }
  }
  return immutable;
}

export async function getSummaries(accountId: string, ids: string[]): Promise<MessageSummary[]> {
  return (await getApiMessages(accountId, ids)).map((m) => toSummary(accountId, m));
}

/** Graph's own link: Outlook on the web for work and personal accounts alike, taking the ids it knows. */
export async function getWebLink(accountId: string, id: string): Promise<string | null> {
  const message = await graph<{ webLink?: string }>(
    accountId,
    `${messagePath(id)}?$select=webLink`,
  );
  return message.webLink ?? null;
}

/** Whole messages, by MIME source; the cache keeps no copy of it, so attachments re-read it. */
async function source(
  accountId: string,
  id: string,
  init: Pick<GraphInit, "opened" | "signal" | "lane"> = {},
) {
  return parseMessage(await graphBytes(accountId, `${messagePath(id)}/$value`, init));
}

export async function getMessage(
  accountId: string,
  id: string,
  opened?: Opened,
  lane?: Lane,
): Promise<MessageDetail> {
  const path = `${messagePath(id)}?$select=${SUMMARY_FIELDS},ccRecipients,bccRecipients,replyTo`;
  const knownDraft = getMessageLabelIds(accountId, id)?.includes("DRAFT");
  // Keep phase timings scoped to the body (`/$value`) request so quick metadata/folder calls don't mask MIME waits.
  const quiet = opened ? { signal: opened.signal, mark: () => {} } : undefined;
  let message: ApiMessage;
  let parsed: Awaited<ReturnType<typeof source>> | null;
  if (knownDraft) {
    message = await graph<ApiMessage>(accountId, path, { opened: quiet, lane });
    parsed = null;
  } else {
    const parallel = new AbortController();
    const forward = () => parallel.abort(opened?.signal.reason);
    if (opened?.signal.aborted) forward();
    else opened?.signal.addEventListener("abort", forward, { once: true });
    const cancelSibling = (err: unknown): never => {
      if (!parallel.signal.aborted) {
        parallel.abort(new DOMException("Sibling request failed.", "AbortError"));
      }
      throw err;
    };
    const metaInit: Pick<GraphInit, "opened" | "signal" | "lane"> = opened
      ? { opened: { signal: parallel.signal, mark: () => {} }, lane }
      : { signal: parallel.signal, lane };
    const mimeInit: Pick<GraphInit, "opened" | "signal" | "lane"> = opened
      ? { opened: { signal: parallel.signal, mark: opened.mark }, lane }
      : { signal: parallel.signal, lane };
    try {
      [message, parsed] = await Promise.all([
        graph<ApiMessage>(accountId, path, metaInit).catch(cancelSibling),
        source(accountId, id, mimeInit).catch(cancelSibling),
      ]);
    } finally {
      opened?.signal.removeEventListener("abort", forward);
    }
  }
  // Graph still reads deleted mail by its immutable id, from Recoverable Items: it's gone.
  if (!(await stillInMailbox(accountId, message.parentFolderId, quiet, lane))) {
    throw new GraphError(404, "ErrorItemNotFound", "Deleted, in Recoverable Items");
  }
  if (message.isDraft && message.changeKey) {
    // Pair the body/files with their revision. Another client may edit a
    // draft between the metadata and MIME reads; never claim the newer key
    // for an older body when the composer checks for conflicts.
    for (let attempt = 0; ; attempt++) {
      parsed = await source(accountId, id, { opened, lane });
      const latest = await graph<ApiMessage>(accountId, path, { opened: quiet, lane });
      if (latest.changeKey === message.changeKey) {
        message = latest;
        break;
      }
      if (attempt === 2) throw new Error("This draft changed while opening. Open it again.");
      message = latest;
    }
  }
  if (!parsed) parsed = await source(accountId, id, { opened });
  const summary = toSummary(accountId, message);
  const attachments = parsed.attachments.map((a, i) => ({
    id: String(i),
    filename: attachmentName(a, i),
    mimeType: a.mimeType,
    size: a.bytes.length,
    contentId: a.contentId ?? undefined,
  }));
  return {
    ...summary,
    snippet: summary.snippet || snippetOf(parsed),
    cc: addresses(message.ccRecipients) || undefined,
    bcc: addresses(message.bccRecipients) || undefined,
    replyTo: addresses(message.replyTo) || undefined,
    bodyHtml: parsed.html,
    bodyText: parsed.text,
    hasAttachments: summary.hasAttachments,
    attachments,
  };
}

export class MessageGone extends Error {
  constructor(id: string) {
    super(`Message ${id} is no longer in this mailbox.`);
    this.name = "MessageGone";
  }
}

export async function fetchAttachment(
  accountId: string,
  id: string,
  attachmentId: string,
): Promise<Uint8Array> {
  const attachment = (await source(accountId, id)).attachments[Number(attachmentId)];
  if (!attachment) throw new MessageGone(`${id} attachment ${attachmentId}`);
  return attachment.bytes;
}

async function headersOf(accountId: string, id: string) {
  try {
    const message = await graph<ApiMessage>(
      accountId,
      `${messagePath(id)}?$select=internetMessageId,internetMessageHeaders`,
    );
    const header = (name: string) =>
      message.internetMessageHeaders?.find((h) => h.name.toLowerCase() === name)?.value ?? null;
    return { messageId: message.internetMessageId ?? null, header };
  } catch (err) {
    if (isNotFound(err)) throw new MessageGone(id);
    throw err;
  }
}

export async function getReplyHeaders(
  accountId: string,
  id: string,
): Promise<{ messageIdHeader: string | null; referencesHeader: string | null }> {
  const { messageId, header } = await headersOf(accountId, id);
  return { messageIdHeader: messageId, referencesHeader: header("references") };
}

export async function getUnsubscribeHeaders(
  accountId: string,
  id: string,
): Promise<{ listUnsubscribe: string; oneClick: boolean }> {
  const { header } = await headersOf(accountId, id);
  return {
    listUnsubscribe: header("list-unsubscribe") ?? "",
    oneClick: /one-click/i.test(header("list-unsubscribe-post") ?? ""),
  };
}
