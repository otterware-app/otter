import * as S from "effect/Schema";
import type { MessageSummary, MessageDetail } from "@otter/contracts/mail-model";

export const SUMMARY_COLUMNS =
  "m.accountId, m.id, m.threadId, m.fromName, m.fromEmail, m.toField, m.cc, m.subject, m.snippet, m.date, m.unread, m.starred, m.hasAttachments, m.labelIds";

export interface MessageRow {
  accountId: string;
  id: string;
  threadId: string;
  fromName: string;
  fromEmail: string;
  toField: string;
  subject: string;
  snippet: string;
  date: number;
  unread: number;
  starred: number;
  hasAttachments: number;
  labelIds: string;
  cc: string | null;
  bcc: string | null;
  replyTo: string | null;
  bodyHtml: string | null;
  bodyText: string | null;
  attachments: string | null;
  detailFetched: number;
  draftRevision: string | null;
  messageIdHeader: string | null;
  referencesHeader: string | null;
  deliveredTo: string | null;
}

const isSender = S.is(S.Struct({ name: S.String, email: S.String }));
const isAttachment = S.is(
  S.Struct({ id: S.String, filename: S.String, mimeType: S.String, size: S.Finite }),
);
const isLabel = S.is(S.String);

function readList<A>(json: string, valid: (item: unknown) => item is A): A[] {
  try {
    const items: unknown = JSON.parse(json);
    return Array.isArray(items) ? items.filter(valid) : [];
  } catch {
    return [];
  }
}

export function parseLabelIds(json: string): string[] {
  return readList(json, isLabel);
}

export function rowToSummary(row: MessageRow): MessageSummary {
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
    labelIds: parseLabelIds(row.labelIds),
    hasAttachments: row.hasAttachments === 1,
  };
}

export interface ThreadRow extends MessageRow {
  sortDate: number;
  threadCount: number;
  threadUnread: number;
  threadStarred: number;
  threadLabels: string | null;
  threadSenders: string;
  threadSubject: string | null;
}

export function rowToThreadSummary(row: ThreadRow): MessageSummary {
  return {
    ...rowToSummary(row),
    // What the conversation started as, not its latest message ("RE: …", "Accepted: …").
    subject: row.threadSubject || row.subject,
    date: row.sortDate,
    threadCount: row.threadCount,
    threadUnread: row.threadUnread === 1,
    threadStarred: row.threadStarred === 1,
    threadLabelIds: row.threadLabels ? row.threadLabels.split(",") : [],
    threadSenders: readList(row.threadSenders, isSender),
  };
}

export function rowToDetail(row: MessageRow): MessageDetail {
  const attachments = row.attachments ? readList(row.attachments, isAttachment) : [];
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
