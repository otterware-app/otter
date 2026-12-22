import * as S from "effect/Schema";
import { recordKey } from "@otter/contracts/formats";
import { evaluate } from "@otter/runtime/effects";
import * as Effect from "effect/Effect";
import { mail as mailOperations } from "../operations/mail.ts";
import {
  ALL_MAIL_LABEL_ID,
  type MailAccount,
  type MailLabel,
  type MessageSummary,
} from "@otter/contracts/mail-model";
import { getAttachmentBytes } from "../storage/attachment-cache.ts";
import { turnedOffMailboxes } from "../visibility.ts";
import { address, bodyText, decodeEntities, localTime, withoutQuote } from "../text.ts";
import {
  listMailboxes,
  mailbox,
  mailboxes,
  optBool,
  optInt,
  optStr,
  str,
  type AgentTool,
} from "@otter/runtime/tool-input";
import { listConnections } from "@otter/runtime/connections/operations";
import { labelsOf, ACCOUNT, labelId, clip, BODY_LIMIT } from "./input.ts";

function threadRow(m: MessageSummary, account: MailAccount, labels: MailLabel[]) {
  const names = new Map(labels.map((l) => [l.id, l.name]));
  const labelIds = (m.threadLabelIds ?? m.labelIds).filter(
    (id) => id !== "UNREAD" && id !== "STARRED",
  );
  return {
    account: account.email,
    threadId: m.threadId,
    messageId: m.id,
    date: localTime(m.date),
    from: address(m.fromName, m.fromEmail),
    to: m.to,
    subject: m.subject,
    snippet: decodeEntities(m.snippet),
    unread: m.threadUnread ?? m.unread,
    starred: m.threadStarred ?? m.starred,
    ...(m.threadCount && m.threadCount > 1 ? { messages: m.threadCount } : {}),
    ...(m.hasAttachments ? { attachments: true } : {}),
    labels: labelIds.map((id) => names.get(id) ?? id),
  };
}

const threadRows = Effect.fn("Agents.threadRows")(function* (
  accounts: MailAccount[],
  messages: MessageSummary[],
) {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const labels = new Map<string, MailLabel[]>();
  for (const id of new Set(messages.map((m) => m.accountId ?? ""))) {
    const account = byId.get(id);
    if (account) labels.set(id, yield* labelsOf(account));
  }
  return messages.flatMap((m) => {
    const account = byId.get(m.accountId ?? "");
    return account ? [threadRow(m, account, labels.get(account.id) ?? [])] : [];
  });
});

export const readingTools: AgentTool[] = [
  {
    name: "list_accounts",
    title: "List mailboxes",
    description:
      "The user's mailboxes (Gmail, IMAP, …) in Otter: each one's address, provider, whether it has a calendar, and what its sign-in still needs permission for (tell the user to allow it in Settings › Accounts rather than retrying). Every other tool names a mailbox by its address.",
    input: { type: "object", properties: {} },
    readOnly: true,
    run: () =>
      Effect.gen(function* () {
        const accounts = yield* listMailboxes();
        const off = turnedOffMailboxes();
        const connections = yield* listConnections("agent");
        const needsOf = (id: string) =>
          connections
            .find((c) => c.source === "account" && c.id === id)
            ?.resources.flatMap((r) => r.needs.map((n) => `${n.consequence} (${n.allow})`)) ?? [];
        return {
          mailboxes: accounts.map((a) => ({
            account: a.email,
            name: a.displayName || a.name,
            provider: a.provider ?? "gmail",
            calendar: a.capabilities?.calendar ?? false,
            // IMAP: a message sits in one folder, so adding a label moves it.
            labels: a.capabilities?.multipleLabels ? "labels" : "folders",
            ...(a.signedOut ? { signedOut: true } : {}),
            ...(off.has(a.id) ? { turnedOff: true } : {}),
            ...(needsOf(a.id).length ? { needsPermission: needsOf(a.id) } : {}),
          })),
        };
      }),
  },
  {
    name: "list_labels",
    title: "List labels",
    description:
      "A mailbox's labels (IMAP: its folders), with unread and total counts. Tools take a label by name.",
    input: { type: "object", properties: { account: ACCOUNT } },
    readOnly: true,
    run: (args) =>
      Effect.gen(function* () {
        const account = yield* mailbox(args);
        const labels = yield* labelsOf(account);
        return {
          labels: labels.map((l) => ({
            name: l.name,
            type: l.type,
            ...(l.unread ? { unread: l.unread } : {}),
            ...(l.total !== undefined ? { total: l.total } : {}),
          })),
        };
      }),
  },
  {
    name: "list_threads",
    title: "List conversations",
    description:
      "The newest conversations in a label (default the inbox), from every mailbox unless one is named. Reads what Otter has on this device, filling in from the server as needed.",
    input: {
      type: "object",
      properties: {
        account: { type: "string", description: "One mailbox, by address; default every one." },
        label: {
          type: "string",
          description:
            "inbox (default), sent, drafts, starred, spam, trash, all, or a label's name.",
        },
        unreadOnly: { type: "boolean" },
        limit: { type: "number", description: "Default 25, at most 100." },
        cursor: { type: "string", description: "The previous page's cursor, for the next page." },
      },
    },
    readOnly: true,
    run: (args) =>
      Effect.gen(function* () {
        const accounts = optStr(args, "account") ? [yield* mailbox(args)] : yield* mailboxes({});
        const ref = optStr(args, "label") ?? "inbox";
        const unread = optBool(args, "unreadOnly") ? ["UNREAD"] : [];
        const rules = [];
        for (const account of accounts) {
          const result = yield* labelsOf(account).pipe(
            Effect.flatMap((labels) => evaluate(() => labelId(account, labels, ref))),
            Effect.result,
          );
          if (result._tag === "Failure") {
            if (accounts.length === 1) return yield* Effect.fail(result.failure);
            continue;
          }
          const id = result.success;
          const all = id === ALL_MAIL_LABEL_ID;
          rules.push({
            accountId: account.id,
            allOf: all ? unread : [id, ...unread],
            noneOf: all ? ["SPAM", "TRASH"] : [],
          });
        }
        const page = yield* mailOperations.listCombinedMessages({
          rules,
          maxResults: optInt(args, "limit", 100) ?? 25,
          pageToken: optStr(args, "cursor"),
        });
        return { threads: yield* threadRows(accounts, page.messages), cursor: page.nextPageToken };
      }),
  },
  {
    name: "search_mail",
    title: "Search mail",
    description:
      "Searches every mailbox (or those named) and answers matching conversations, newest first, up to 50 per mailbox per page. Gmail's search syntax: words, and operators like from:, to:, subject:, has:attachment, is:unread, is:starred, in:inbox, label:, newer_than:7d, older_than:1y, after:2026/01/31, before:, -word. Gmail runs it on the server; mailboxes without server search run the same operators on what's on this device.",
    input: {
      type: "object",
      properties: {
        query: { type: "string" },
        accounts: {
          type: "array",
          items: { type: "string" },
          description: "Mailboxes to search, by address; default every one.",
        },
        cursor: { type: "string", description: "The previous page's cursor, for the next page." },
      },
      required: ["query"],
    },
    readOnly: true,
    run: (args) =>
      Effect.gen(function* () {
        const accounts = yield* mailboxes(args);
        const cursor = optStr(args, "cursor");
        const result = yield* mailOperations.search({
          q: str(args, "query"),
          accountIds: accounts.map((a) => a.id),
          cursors: cursor ? yield* readCursors(cursor) : undefined,
        });
        return {
          threads: yield* threadRows(accounts, result.messages),
          estimate: result.estimate,
          ...(result.cursors ? { cursor: JSON.stringify(result.cursors) } : {}),
          ...(result.offline ? { note: "Offline: only mail on this device was searched." } : {}),
        };
      }),
  },
  {
    name: "get_thread",
    title: "Read a conversation",
    description:
      "A whole conversation: every message's sender, recipients, date, text and attachments (oldest first). Quoted history is left out of each message unless includeQuoted is set, since the earlier messages are there. Reading doesn't mark it read.",
    input: {
      type: "object",
      properties: {
        account: ACCOUNT,
        threadId: { type: "string" },
        includeQuoted: { type: "boolean" },
      },
      required: ["threadId"],
    },
    readOnly: true,
    run: (args) =>
      Effect.gen(function* () {
        const account = yield* mailbox(args);
        const threadId = str(args, "threadId");
        const summaries = yield* mailOperations.getThread({
          accountId: account.id,
          threadId,
          hydrate: true,
        });
        if (summaries.length === 0)
          return yield* Effect.fail(
            new Error(`No conversation ${threadId} in ${account.email}. Find it with search_mail.`),
          );
        const quoted = optBool(args, "includeQuoted") ?? false;
        const labels = yield* labelsOf(account);
        // A draft in Trash was discarded: it isn't part of the conversation (as in the reader).
        const kept = summaries.filter(
          (m) => !(m.labelIds.includes("DRAFT") && m.labelIds.includes("TRASH")),
        );
        const details = yield* Effect.forEach(
          kept,
          (m) => mailOperations.getMessage({ accountId: account.id, messageId: m.id }),
          { concurrency: 4 },
        );
        const messages = yield* Effect.forEach(
          details.filter((d) => d !== null),
          (d) =>
            Effect.gen(function* () {
              const draft = d.labelIds.includes("DRAFT")
                ? (yield* mailOperations.getDraftForMessage({
                    accountId: account.id,
                    messageId: d.id,
                  })).draftId
                : null;
              const text = bodyText(d);
              return {
                messageId: d.id,
                date: localTime(d.date),
                from: address(d.fromName, d.fromEmail),
                to: d.to,
                ...(d.cc ? { cc: d.cc } : {}),
                ...(d.subject !== summaries[0].subject ? { subject: d.subject } : {}),
                ...(d.unread ? { unread: true } : {}),
                ...(draft ? { draftId: draft } : {}),
                body: clip(quoted ? text : withoutQuote(text), BODY_LIMIT),
                ...(d.attachments.length
                  ? {
                      attachments: d.attachments.map((a) => ({
                        attachmentId: a.id,
                        filename: a.filename,
                        mimeType: a.mimeType,
                        size: a.size,
                      })),
                    }
                  : {}),
              };
            }),
          { concurrency: 4 },
        );
        const row = threadRow(
          { ...summaries[0], threadLabelIds: [...new Set(summaries.flatMap((m) => m.labelIds))] },
          account,
          labels,
        );
        return {
          account: account.email,
          threadId,
          subject: summaries[0].subject,
          labels: row.labels,
          starred: summaries.some((m) => m.starred),
          messages,
        };
      }),
  },
  {
    name: "get_attachment",
    title: "Download an attachment",
    description:
      "Saves one of a message's attachments (from get_thread) to a file on this device and answers its path. The connected agent also receives supported file content.",
    input: {
      type: "object",
      properties: {
        account: ACCOUNT,
        messageId: { type: "string" },
        attachmentId: { type: "string" },
      },
      required: ["messageId", "attachmentId"],
    },
    readOnly: true,
    needsFiles: true,
    run: (args, ctx) =>
      Effect.gen(function* () {
        const account = yield* mailbox(args);
        const messageId = str(args, "messageId");
        const attachmentId = str(args, "attachmentId");
        const detail = yield* mailOperations.getMessage({
          accountId: account.id,
          messageId,
        });
        if (!detail) return yield* Effect.fail(new Error(`Message ${messageId} was deleted.`));
        const meta = detail.attachments.find((a) => a.id === attachmentId);
        if (!meta)
          return yield* Effect.fail(
            new Error(`Message ${messageId} has no attachment ${attachmentId}.`),
          );
        const bytes = yield* getAttachmentBytes(account.id, messageId, attachmentId);
        const path = yield* ctx.caller.files!.save(meta.filename || "attachment", bytes);
        return { path, filename: meta.filename, mimeType: meta.mimeType, size: bytes.length };
      }),
  },
];

const readCursors = S.decodeUnknownEffect(
  S.fromJsonString(S.Record(recordKey, S.NullOr(S.String))),
);
