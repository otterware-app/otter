import { normalizeAddressList, parseAddressEntry, splitAddressList } from "../../client/address.ts";
import { signatureFor } from "../../client/alias-mailboxes.ts";
import {
  computeReply,
  computeReplyAll,
  forwardBlock,
  prefixSubject,
  replyBlock,
} from "../../client/reply.ts";
import { addressesOf, replyAddress } from "../../client/send-from.ts";
import type { ComposeAttachment, MailAccount, MessageDetail } from "../../client/types.ts";
import { mailboxPrincipal } from "@otter/contracts/mail";

import { htmlToPlain, plainToHtml } from "../compose-text.ts";
import type { DraftFields, RecoveryDraft } from "../draft-recovery.ts";
import type { Mailbox } from "../mailboxes.ts";

export type ComposeRoute = Partial<DraftFields> & {
  account?: string;
  replyTo?: string;
  mode?: RecoveryDraft["mode"];
  thread?: string;
  draft?: string;
  recovery?: string;
};

export function composeMailbox(mailboxes: Mailbox[], requested?: string, restored?: RecoveryDraft) {
  if (!restored)
    return requested === undefined
      ? mailboxes.find(({ enabled }) => enabled)
      : mailboxes.find(({ look }) => look.id === requested);
  // Swift stored the mailbox email as the sender id. An alias may since have been removed.
  const matching = mailboxes.filter(
    ({ account }) =>
      mailboxPrincipal(account) === restored.principal &&
      (account.id === restored.sender.id ||
        account.email.toLowerCase() === restored.sender.id.toLowerCase()),
  );
  return (
    matching.find(({ look }) => look.id === restored.account) ??
    matching.find(({ alias }) => !alias)
  );
}

export function fieldsOf(detail: MessageDetail): DraftFields {
  return {
    to: detail.to,
    cc: detail.cc ?? "",
    bcc: detail.bcc ?? "",
    subject: detail.subject,
    body: detail.bodyText ?? htmlToPlain(detail.bodyHtml ?? ""),
  };
}

export function signature(account: MailAccount, address: string) {
  const text = htmlToPlain(signatureFor(account, address) ?? "");
  return text ? `\n\n${text}` : "";
}

export function replaceSignature(body: string, previous: string, next: string, quote: string) {
  // Leave an edited signature or quote alone.
  if (!body.endsWith(previous + quote)) return body;
  return body.slice(0, body.length - previous.length - quote.length) + next + quote;
}

type Answer = {
  from: string;
  fields: Partial<Pick<DraftFields, "to" | "cc" | "subject">>;
  quote: string;
  replyTo?: MessageDetail;
  forwarding: boolean;
};

function answerTo(
  { account, alias }: Mailbox,
  { mode, replyTo }: ComposeRoute,
  source: MessageDetail | null,
  formatDate: (timestamp: number) => string,
): Answer {
  const from = alias ?? account.email;
  if (source && mode === "forward")
    return {
      from,
      fields: { subject: prefixSubject("Fwd", source.subject) },
      quote: forwardBlock(source, htmlToPlain, formatDate),
      forwarding: true,
    };
  if (source && replyTo) {
    const recipients = mode === "replyAll" ? computeReplyAll : computeReply;
    return {
      from: replyAddress(account, source, alias),
      fields: {
        ...recipients(source, addressesOf(account)),
        subject: prefixSubject("Re", source.subject),
      },
      quote: replyBlock(source, htmlToPlain, formatDate),
      replyTo: source,
      forwarding: false,
    };
  }
  return { from, fields: {}, quote: "", forwarding: false };
}

function savedVersion(restored: RecoveryDraft | undefined, draft: MessageDetail | null) {
  if (restored)
    return {
      address: restored.sender.address,
      fields: restored.fields,
      html: restored.bodyHtml ?? draft?.bodyHtml,
    };
  return draft && { address: draft.fromEmail, fields: fieldsOf(draft), html: draft.bodyHtml };
}

function newFields(params: ComposeRoute, answer: Answer, signatureText: string): DraftFields {
  return {
    to: answer.fields.to ?? params.to ?? "",
    cc: answer.fields.cc ?? params.cc ?? "",
    bcc: params.bcc ?? "",
    subject: answer.fields.subject ?? params.subject ?? "",
    body: (params.body ?? "") + signatureText + answer.quote,
  };
}

export function initialMessage(
  mailbox: Mailbox,
  params: ComposeRoute,
  source: MessageDetail | null,
  restored: RecoveryDraft | undefined,
  formatDate: (timestamp: number) => string,
) {
  const { account } = mailbox;
  const answer = answerTo(mailbox, params, source, formatDate);
  const { replyTo } = answer;
  const draft = params.draft ? source : null;
  const saved = savedVersion(restored, draft);
  const address = saved?.address ?? answer.from;
  const sourceThreadId = replyTo || draft ? (params.thread ?? source?.threadId) : undefined;
  return {
    fields: saved?.fields ?? newFields(params, answer, signature(account, address)),
    sender: { id: account.id, address },
    html: saved?.html,
    quote: answer.quote,
    editing: Boolean(saved),
    replying: Boolean(replyTo),
    forwarding: answer.forwarding,
    threadId: restored?.anchor.threadId ?? sourceThreadId,
    reply: restored?.reply ?? (replyTo && { id: replyTo.id, threadId: replyTo.threadId }),
  };
}

export function composePayload(
  address: string,
  fields: DraftFields,
  original: { text: string; html: string | null | undefined },
  files: ComposeAttachment[],
) {
  return {
    from: address,
    to: normalizeAddressList(fields.to),
    cc: normalizeAddressList(fields.cc) || undefined,
    bcc: normalizeAddressList(fields.bcc) || undefined,
    subject: fields.subject,
    body: fields.body,
    bodyHtml:
      original.html && fields.body === original.text ? original.html : plainToHtml(fields.body),
    attachments: files,
  };
}

export function readyToSend(payload: ReturnType<typeof composePayload>): boolean {
  const addresses = [payload.to, payload.cc ?? "", payload.bcc ?? ""].flatMap(splitAddressList);
  return (
    addresses.length > 0 &&
    addresses.every((entry) => /^[^\s@<>]+@[^\s@<>]+$/.test(parseAddressEntry(entry).email)) &&
    Boolean(payload.subject.trim() || payload.body.trim() || payload.attachments.length)
  );
}
