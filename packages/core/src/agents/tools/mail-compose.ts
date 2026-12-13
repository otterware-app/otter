import { attempt } from "../../runtime/effects.ts";
import * as Effect from "effect/Effect";
import { mail as mailOperations } from "../../mail/operations/mail.ts";
import { toBase64 } from "../../runtime/bytes.ts";
import { type ComposeAttachment, type MailAccount } from "@otter/contracts/mail-model";
import { attachmentBytes } from "../../mail/queries.ts";
import {
  addressesOf,
  computeReply,
  computeReplyAll,
  prefixSubject,
  replyAddress,
} from "@otter/shared/mail-address";
import {
  address,
  bodyText,
  escapeHtml,
  fullDate,
  htmlToText,
  textToHtml,
} from "../../mail/text.ts";
import {
  mailbox,
  optBool,
  optStr,
  str,
  strList,
  type AgentTool,
  type ToolArgs,
  type ToolContext,
} from "./tool.ts";
import { clip, ACCOUNT } from "./mail-input.ts";

type Composed = {
  from?: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  body: string;
  bodyHtml?: string;
  threadId?: string;
  replyToMessageId?: string;
  attachments: ComposeAttachment[];
};

const MIME_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  svg: "image/svg+xml",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  html: "text/html",
  ics: "text/calendar",
  json: "application/json",
  zip: "application/zip",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

const mimeTypeOf = (name: string) =>
  MIME_TYPES[name.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";

const compose = Effect.fn("Agents.compose")(function* (
  args: ToolArgs,
  account: MailAccount,
  ctx: ToolContext,
) {
  const replyTo = optStr(args, "replyTo");
  const forward = optStr(args, "forward");
  if (replyTo && forward)
    return yield* Effect.fail(new Error(`Use "replyTo" or "forward", not both.`));
  const sourceId = replyTo ?? forward;
  const source = sourceId
    ? yield* mailOperations.getMessage({
        accountId: account.id,
        messageId: sourceId,
      })
    : null;
  if (sourceId && !source) return yield* Effect.fail(new Error(`Message ${sourceId} was deleted.`));

  let to = optStr(args, "to");
  let cc = optStr(args, "cc");
  let subject = optStr(args, "subject");
  let quoteText = "";
  let quoteHtml = "";
  const attachments: ComposeAttachment[] = [];

  if (source && replyTo) {
    const reply = optBool(args, "replyAll") ? computeReplyAll : computeReply;
    const recipients = reply(source, addressesOf(account));
    to ??= recipients.to;
    cc ??= recipients.cc;
    subject ??= prefixSubject("Re", source.subject);
    const intro = `On ${fullDate(source.date)}, ${address(source.fromName, source.fromEmail)} wrote:`;
    const quoted = bodyText(source);
    quoteText = `\n\n${intro}\n${quoted
      .split("\n")
      .map((l) => `> ${l}`)
      .join("\n")}`;
    quoteHtml =
      `<br><div class="gmail_quote"><div>${escapeHtml(intro)}</div>` +
      `<blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px #ccc solid;padding-left:1ex">` +
      `${source.bodyHtml ?? textToHtml(quoted)}</blockquote></div>`;
  }
  if (source && forward) {
    subject ??= prefixSubject("Fwd", source.subject);
    const head = [
      "---------- Forwarded message ----------",
      `From: ${address(source.fromName, source.fromEmail)}`,
      `Date: ${fullDate(source.date)}`,
      `Subject: ${source.subject}`,
      `To: ${source.to}`,
    ];
    quoteText = `\n\n${head.join("\n")}\n\n${bodyText(source)}`;
    quoteHtml =
      `<br><div class="gmail_quote">${head.map((l) => `<div>${escapeHtml(l)}</div>`).join("")}` +
      `<br>${source.bodyHtml ?? textToHtml(bodyText(source))}</div>`;
    for (const a of source.attachments) {
      const bytes = yield* attachmentBytes(account.id, source.id, a.id);
      attachments.push({
        name: a.filename,
        mimeType: a.mimeType,
        size: bytes.length,
        base64: toBase64(bytes),
      });
    }
  }
  for (const path of strList(args, "attachments") ?? []) {
    if (!ctx.caller.files)
      return yield* Effect.fail(new Error("Attaching files needs the Mac app."));
    const file = yield* attempt(() => ctx.caller.files!.read(path));
    attachments.push({
      name: file.name,
      mimeType: mimeTypeOf(file.name),
      size: file.bytes.length,
      base64: toBase64(file.bytes),
    });
  }

  const body = typeof args.body === "string" ? args.body.trimEnd() : "";
  const signature = account.signature?.trim();
  return {
    from: source && replyTo ? replyAddress(account, source) : undefined,
    to: to ?? "",
    cc,
    bcc: optStr(args, "bcc"),
    subject: subject ?? "",
    body: body + (signature ? `\n\n-- \n${htmlToText(signature)}` : "") + quoteText,
    ...(signature || quoteHtml
      ? {
          bodyHtml:
            textToHtml(body) +
            (signature ? `<br><br><div data-signature="">${signature}</div>` : "") +
            quoteHtml,
        }
      : {}),
    threadId: source && replyTo ? source.threadId : undefined,
    replyToMessageId: replyTo,
    attachments,
  };
});

function describeMail(account: MailAccount, mail: Composed, body: string): string {
  return [
    `From: ${mail.from ?? account.email}`,
    `To: ${mail.to || "(nobody yet)"}`,
    ...(mail.cc ? [`Cc: ${mail.cc}`] : []),
    ...(mail.bcc ? [`Bcc: ${mail.bcc}`] : []),
    `Subject: ${mail.subject || "(no subject)"}`,
    ...(mail.attachments.length
      ? [`Attachments: ${mail.attachments.map((a) => a.name).join(", ")}`]
      : []),
    "",
    clip(body.trim(), 600),
  ].join("\n");
}

const COMPOSE_INPUT = {
  account: { type: "string", description: "The mailbox to send from (its address)." },
  to: {
    type: "string",
    description: "Recipients, comma-separated. Replies fill it in when left out.",
  },
  cc: { type: "string" },
  bcc: { type: "string" },
  subject: { type: "string", description: "Replies and forwards fill it in when left out." },
  body: {
    type: "string",
    description:
      "Plain text. The mailbox's signature and, for replies and forwards, the original message are added below it.",
  },
  replyTo: {
    type: "string",
    description:
      "A messageId to reply to: the reply joins its conversation, goes to its sender (with replyAll, everyone on it) and quotes it.",
  },
  replyAll: { type: "boolean" },
  forward: {
    type: "string",
    description: "A messageId to forward, with its attachments. Needs `to`.",
  },
  attachments: {
    type: "array",
    items: { type: "string" },
    description: "Paths of files on this Mac to attach.",
  },
} as const;

export const composeTools: AgentTool[] = [
  {
    name: "save_draft",
    title: "Save a draft",
    description:
      "Writes a message into the mailbox's Drafts without sending it, for the user to review and send from Otter. The safe way to prepare mail. With draftId, replaces that draft.",
    input: {
      type: "object",
      properties: {
        ...COMPOSE_INPUT,
        account: { type: "string", description: "The mailbox the draft is in (its address)." },
        draftId: { type: "string", description: "The draft to replace." },
      },
    },
    run: (args, ctx) =>
      Effect.gen(function* () {
        const account = yield* mailbox(args);
        const mail = yield* compose(args, account, ctx);
        const saved = yield* mailOperations.saveDraft({
          accountId: account.id,
          draftId: optStr(args, "draftId"),
          from: mail.from,
          to: mail.to,
          cc: mail.cc,
          bcc: mail.bcc,
          subject: mail.subject,
          body: mail.body,
          bodyHtml: mail.bodyHtml,
          threadId: mail.threadId,
          attachments: mail.attachments,
        });
        if ("conflict" in saved)
          return yield* Effect.fail(new Error("The draft changed. Read it again before editing."));
        if ("gone" in saved) return yield* Effect.fail(new Error("The draft was sent or deleted."));
        ctx.changed?.({
          action: optStr(args, "draftId") ? "updated" : "created",
          title: mail.subject || "(no subject)",
          target: { kind: "draft", id: saved.draftId, accountId: account.id },
        });
        return { draftId: saved.draftId, threadId: saved.threadId };
      }),
  },
  {
    name: "delete_draft",
    title: "Delete a draft",
    permanent: true,
    description: "Deletes a draft (its draftId is in get_thread).",
    input: {
      type: "object",
      properties: { account: ACCOUNT, draftId: { type: "string" } },
      required: ["draftId"],
    },
    run: (args, ctx) =>
      Effect.gen(function* () {
        const account = yield* mailbox(args);
        const draftId = str(args, "draftId");
        yield* ctx.confirm(`Delete draft ${draftId} in ${account.email}`);
        yield* mailOperations.deleteDraft({ accountId: account.id, draftId });
        ctx.changed?.({
          action: "deleted",
          title: "Draft",
          target: { kind: "draft", id: draftId, accountId: account.id },
        });
        return { deleted: true };
      }),
  },
  {
    name: "send_email",
    title: "Send email",
    permanent: true,
    description:
      "Sends a message: new, a reply (replyTo) or a forward (forward). Only when the user asked for it to be sent; otherwise use save_draft. With draftId, that draft is deleted once it's sent.",
    input: {
      type: "object",
      properties: {
        ...COMPOSE_INPUT,
        draftId: { type: "string", description: "A draft this message replaces." },
      },
    },
    run: (args, ctx) =>
      Effect.gen(function* () {
        const account = yield* mailbox(args);
        const mail = yield* compose(args, account, ctx);
        if (!mail.to) return yield* Effect.fail(new Error(`"to" is required.`));
        const body = typeof args.body === "string" ? args.body : "";
        yield* ctx.confirm(describeMail(account, mail, body));
        const draftId = optStr(args, "draftId");
        const result = yield* mailOperations.sendMessage({
          accountId: account.id,
          draftId,
          ...mail,
        });
        switch (result.status) {
          case "uncertain":
            return {
              status: result.status,
              note: "Delivery could not be confirmed. Check Sent before retrying. Do not send again automatically.",
            };
          case "pending":
            return {
              status: result.status,
              note: "Still uploading. Do not retry. Otter will notify the user if it fails.",
            };
          case "scheduled":
            return { status: result.status };
          case "sent":
            if (draftId)
              ctx.changed?.({
                action: "deleted",
                title: mail.subject || "Draft",
                target: { kind: "draft", id: draftId, accountId: account.id },
              });
            return { sent: true, messageId: result.messageId };
        }
      }),
  },
];
