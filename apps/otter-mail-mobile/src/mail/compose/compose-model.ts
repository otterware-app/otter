import {
  normalizeAddressList,
  parseAddressEntry,
  splitAddressList,
} from "@otter/client/mail/address";
import { signatureFor } from "@otter/client/mail/alias-mailboxes";
import {
  computeReply,
  computeReplyAll,
  forwardBlock,
  prefixSubject,
  replyBlock,
} from "@otter/client/mail/reply";
import { addressesOf, replyAddress } from "@otter/client/mail/send-from";
import type { ComposeAttachment, MailAccount, MessageDetail } from "@otter/client/mail/types";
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

export function initialMessage(
  mailbox: Mailbox,
  params: ComposeRoute,
  source: MessageDetail | null,
  restored: RecoveryDraft | undefined,
  formatDate: (timestamp: number) => string,
) {
  const { account, alias } = mailbox;
  const draft = params.draft ? source : null;
  const replyTo = params.replyTo && params.mode !== "forward" ? source : null;
  const forward = params.mode === "forward" ? source : null;
  const address =
    restored?.sender.address ??
    draft?.fromEmail ??
    (replyTo ? replyAddress(account, replyTo, alias) : (alias ?? account.email));
  const reply = replyTo
    ? (params.mode === "replyAll" ? computeReplyAll : computeReply)(replyTo, addressesOf(account))
    : undefined;
  const quote = forward
    ? forwardBlock(forward, htmlToPlain, formatDate)
    : replyTo
      ? replyBlock(replyTo, htmlToPlain, formatDate)
      : "";
  const fields: DraftFields =
    restored?.fields ??
    (draft
      ? fieldsOf(draft)
      : {
          to: reply?.to ?? params.to ?? "",
          cc: reply?.cc ?? params.cc ?? "",
          bcc: params.bcc ?? "",
          subject: replyTo
            ? prefixSubject("Re", replyTo.subject)
            : forward
              ? prefixSubject("Fwd", forward.subject)
              : (params.subject ?? ""),
          body: (params.body ?? "") + signature(account, address) + quote,
        });
  return {
    fields,
    sender: { id: account.id, address },
    html: restored?.bodyHtml ?? draft?.bodyHtml,
    quote,
    editing: Boolean(restored || draft),
    replying: Boolean(replyTo),
    forwarding: Boolean(forward),
    threadId:
      restored?.anchor.threadId ??
      (replyTo || draft ? (params.thread ?? source?.threadId) : undefined),
    reply:
      restored?.reply ?? (replyTo ? { id: replyTo.id, threadId: replyTo.threadId } : undefined),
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
