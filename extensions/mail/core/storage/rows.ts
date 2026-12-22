import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import * as G from "effect/SchemaGetter";
import type { MessageSummary, MessageDetail } from "@otter/contracts/mail-model";

export const SUMMARY_COLUMNS =
  "m.accountId, m.id, m.threadId, m.fromName, m.fromEmail, m.toField, m.cc, m.subject, m.snippet, m.date, m.unread, m.starred, m.hasAttachments, m.labelIds";

const jsonList = S.fromJsonString(S.Array(S.Unknown)).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some([]))),
);
const labels = S.mutable(S.Array(S.String));
export const labelsJson = S.Union([
  S.fromJsonString(labels),
  jsonList.pipe(
    S.decodeTo(labels, {
      decode: G.transform((items) => items.filter((id): id is string => typeof id === "string")),
      encode: G.passthroughSubtype(),
    }),
  ),
]);
export const readIds = S.decodeUnknownEffect(S.Array(S.Struct({ id: S.String })));
export const readCount = S.decodeUnknownEffect(S.Array(S.Struct({ n: S.Number })));
export const readLabelState = S.decodeUnknownEffect(
  S.Array(S.Struct({ labelIds: labelsJson, unread: S.Number })),
);
export const readTotals = S.decodeUnknownEffect(
  S.Array(S.Struct({ total: S.Number, unread: S.Number })),
);
const summary = S.Struct({
  accountId: S.String,
  id: S.String,
  threadId: S.String,
  fromName: S.String,
  fromEmail: S.String,
  toField: S.String,
  subject: S.String,
  snippet: S.String,
  date: S.Number,
  unread: S.Number,
  starred: S.Number,
  hasAttachments: S.Number,
  labelIds: labelsJson,
  cc: S.NullOr(S.String),
});
const copy = S.Struct({
  ...summary.fields,
  deliveredTo: S.NullOr(S.String),
  messageIdHeader: S.NullOr(S.String),
});
const detail = S.Struct({
  ...summary.fields,
  bcc: S.NullOr(S.String),
  replyTo: S.NullOr(S.String),
  bodyHtml: S.NullOr(S.String),
  bodyText: S.NullOr(S.String),
  attachments: jsonList,
  detailFetched: S.Number,
  draftRevision: S.NullOr(S.String),
});
const thread = S.Struct({
  ...summary.fields,
  sortDate: S.Number,
  threadCount: S.Number,
  threadUnread: S.Number,
  threadStarred: S.Number,
  threadLabels: S.NullOr(S.String),
  threadSenders: jsonList,
  threadSubject: S.NullOr(S.String),
});
export type MessageRow = typeof copy.Type;
export const readCopies = S.decodeUnknownEffect(S.Array(copy));
export const readSummaries = S.decodeUnknownEffect(S.Array(summary));
export const readSearch = S.decodeUnknownEffect(
  S.Array(S.Struct({ ...summary.fields, draftInThread: S.optional(S.Number) })),
);
export const readDetail = S.decodeUnknownEffect(S.Array(detail));
export const readThreads = S.decodeUnknownEffect(S.Array(thread));
const isSender = S.is(S.Struct({ name: S.String, email: S.String }));
const isAttachment = S.is(
  S.Struct({ id: S.String, filename: S.String, mimeType: S.String, size: S.Finite }),
);

export function rowToSummary(row: typeof summary.Type): MessageSummary {
  return {
    id: row.id,
    accountId: row.accountId,
    threadId: row.threadId,
    fromName: row.fromName,
    fromEmail: row.fromEmail,
    to: row.toField,
    cc: row.cc ?? undefined,
    subject: row.subject,
    snippet: row.snippet,
    date: row.date,
    unread: row.unread === 1,
    starred: row.starred === 1,
    labelIds: row.labelIds,
    hasAttachments: row.hasAttachments === 1,
  };
}

export function rowToThreadSummary(row: typeof thread.Type): MessageSummary {
  return {
    ...rowToSummary(row),
    // What the conversation started as, not its latest message ("RE: …", "Accepted: …").
    subject: row.threadSubject || row.subject,
    date: row.sortDate,
    threadCount: row.threadCount,
    threadUnread: row.threadUnread === 1,
    threadStarred: row.threadStarred === 1,
    threadLabelIds: row.threadLabels ? row.threadLabels.split(",") : [],
    threadSenders: row.threadSenders.filter(isSender),
  };
}

export function rowToDetail(row: typeof detail.Type): MessageDetail {
  const attachments = row.attachments.filter(isAttachment);
  return {
    ...rowToSummary(row),
    bcc: row.bcc ?? undefined,
    replyTo: row.replyTo ?? undefined,
    draftRevision: row.draftRevision ?? undefined,
    bodyHtml: row.bodyHtml,
    bodyText: row.bodyText,
    attachments,
  };
}
