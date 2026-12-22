import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { parseMessage } from "../../protocols/index.ts";
import { getMessageLabelIds } from "../../storage/mail-store.ts";
import type { MessageDetail, MessageSummary } from "@otter/contracts/mail-model";
import { attachmentName, formatAddresses, snippetOf } from "../imap/messages.ts";
import type { Opened, ReplyHeaders, UnsubscribeHeaders } from "../provider.ts";
import * as answers from "./answers.ts";
import { labelsFor, stillInMailbox } from "./folders.ts";
import {
  askGraph,
  askGraphBytes,
  batchError,
  graphBatch,
  GraphError,
  type BatchResponse,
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
  subject?: string | null;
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

const readMessages = (accountId: string, ids: string[], fields: string) =>
  graphBatch(
    accountId,
    ids.map((id) => ({ method: "GET", url: `${messagePath(id)}?$select=${fields}` })),
  );

const readMessage = S.decodeUnknownEffect(answers.message);
const messageIn = ({ body }: BatchResponse) => readMessage(body);

/**
 * Messages by id; those gone are left out. Sync (`readable`) leaves out those
 * this sign-in may not read too (moved into a locked folder, say); a write
 * must not, or it would seem done while Outlook kept the message as it was.
 */
export const getApiMessages = Effect.fnUntraced(function* (
  accountId: string,
  ids: string[],
  fields = SUMMARY_FIELDS,
  readable = false,
) {
  const messages: ApiMessage[] = [];
  for (const answer of yield* readMessages(accountId, ids, fields)) {
    if (ok(answer)) messages.push(yield* messageIn(answer));
    else if (answer && answer.status !== 404) {
      const err = batchError(answer);
      if (!readable || !isAccessDenied(err)) return yield* Effect.fail(err);
    }
  }
  return messages;
});

export const findApiMessages = Effect.fnUntraced(function* (accountId: string, ids: string[]) {
  const found: ApiMessage[] = [];
  const gone: string[] = [];
  const read = yield* readMessages(accountId, ids, SUMMARY_FIELDS);
  for (const [i, answer] of read.entries()) {
    if (ok(answer)) found.push(yield* messageIn(answer));
    else if (answer?.status === 404) gone.push(ids[i]!);
    else if (!answer) return yield* Effect.fail(new Error("Outlook didn't answer for a message."));
    else if (!isAccessDenied(batchError(answer))) return yield* Effect.fail(batchError(answer));
  }
  return { found, gone };
});

/** `$search` ignores the immutable-id preference: its results carry regular ids, which change on a move. */
export const REGULAR_ID_PREFIXES = ["AAMk", "AQMk"];
export const isRegularId = (id: string) => REGULAR_ID_PREFIXES.some((p) => id.startsWith(p));

export const toImmutableIds = Effect.fnUntraced(function* (accountId: string, ids: string[]) {
  const immutable = new Map<string, string>();
  for (let start = 0; start < ids.length; start += 1000) {
    const { value = [] } = yield* askGraph(
      answers.translatedIds,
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
    for (const { sourceId, targetId } of value) if (targetId) immutable.set(sourceId, targetId);
  }
  return immutable;
});

export const getSummaries = (accountId: string, ids: string[]) =>
  Effect.map(getApiMessages(accountId, ids), (messages) =>
    messages.map((m) => toSummary(accountId, m)),
  );

/** Graph's own link: Outlook on the web for work and personal accounts alike, taking the ids it knows. */
export const getWebLink = (accountId: string, id: string) =>
  askGraph(answers.webLink, accountId, `${messagePath(id)}?$select=webLink`).pipe(
    Effect.map(({ webLink }) => webLink ?? null),
  );

/** Whole messages, by MIME source; the cache keeps no copy of it, so attachments re-read it. */
const source = (accountId: string, id: string, init: Pick<GraphInit, "opened"> = {}) =>
  askGraphBytes(accountId, `${messagePath(id)}/$value`, init).pipe(
    Effect.flatMap((bytes) => parseMessage(bytes)),
  );

/**
 * A draft's body and files, with the revision they are at. Another client may edit it between
 * the two reads; never claim the newer key for an older body when the composer checks for conflicts.
 */
const pairedWithRevision = Effect.fnUntraced(function* (
  accountId: string,
  id: string,
  known: ApiMessage,
  readMetadata: Effect.Effect<ApiMessage, Error>,
  opened?: Opened,
) {
  let message = known;
  for (let tries = 0; tries < 3; tries++) {
    const parsed = yield* source(accountId, id, { opened });
    const latest = yield* readMetadata;
    if (latest.changeKey === message.changeKey) return { message: latest, parsed };
    message = latest;
  }
  return yield* Effect.fail(new Error("This draft changed while opening. Open it again."));
});

export const getMessage = Effect.fnUntraced(function* (
  accountId: string,
  id: string,
  opened?: Opened,
) {
  const path = `${messagePath(id)}?$select=${SUMMARY_FIELDS},ccRecipients,bccRecipients,replyTo`;
  // Keep phase timings scoped to the body (`/$value`) request so quick metadata/folder calls don't mask MIME waits.
  const quiet = opened ? { mark: () => {} } : undefined;
  const readMetadata = askGraph(answers.message, accountId, path, { opened: quiet });
  const knownDraft = (yield* getMessageLabelIds(accountId, id))?.includes("DRAFT");
  const first = yield* Effect.all(
    {
      message: readMetadata,
      parsed: knownDraft ? Effect.succeed(null) : source(accountId, id, { opened }),
    },
    { concurrency: 2 },
  );
  // Graph still reads deleted mail by its immutable id, from Recoverable Items: it's gone.
  if (!(yield* stillInMailbox(accountId, first.message.parentFolderId, quiet)))
    return yield* Effect.fail(
      new GraphError(404, "ErrorItemNotFound", "Deleted, in Recoverable Items"),
    );
  const revised =
    first.message.isDraft && first.message.changeKey
      ? yield* pairedWithRevision(accountId, id, first.message, readMetadata, opened)
      : null;
  const message = revised?.message ?? first.message;
  const parsed = revised?.parsed ?? first.parsed ?? (yield* source(accountId, id, { opened }));
  return detailOf(accountId, message, parsed);
});

function detailOf(
  accountId: string,
  message: ApiMessage,
  parsed: Effect.Success<ReturnType<typeof parseMessage>>,
): MessageDetail {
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

export const fetchAttachment = Effect.fnUntraced(function* (
  accountId: string,
  id: string,
  attachmentId: string,
) {
  const attachment = (yield* source(accountId, id)).attachments[Number(attachmentId)];
  if (!attachment) return yield* Effect.fail(new MessageGone(`${id} attachment ${attachmentId}`));
  return attachment.bytes;
});

const headersOf = (accountId: string, id: string) =>
  askGraph(
    answers.headers,
    accountId,
    `${messagePath(id)}?$select=internetMessageId,internetMessageHeaders`,
  ).pipe(
    Effect.map((message) => ({
      messageId: message.internetMessageId ?? null,
      header: (name: string) =>
        message.internetMessageHeaders?.find((h) => h.name.toLowerCase() === name)?.value ?? null,
    })),
    Effect.catchTag("GraphError", (error) =>
      Effect.fail(isNotFound(error) ? new MessageGone(id) : error),
    ),
  );

export const getReplyHeaders = (accountId: string, id: string) =>
  headersOf(accountId, id).pipe(
    Effect.map(({ messageId, header }): ReplyHeaders => ({
      messageIdHeader: messageId,
      referencesHeader: header("references"),
    })),
  );

export const getUnsubscribeHeaders = (accountId: string, id: string) =>
  headersOf(accountId, id).pipe(
    Effect.map(({ header }): UnsubscribeHeaders => ({
      listUnsubscribe: header("list-unsubscribe") ?? "",
      oneClick: /one-click/i.test(header("list-unsubscribe-post") ?? ""),
    })),
  );
