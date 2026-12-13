import { placeHref as hrefOf } from "@otter/client/places";

export type MailLoc = {
  mailbox: string;
  label: string;
  messageId: string | null;
  account: string | null;
  focusId: string | null;
};

export const sameLoc = (a: MailLoc, b: MailLoc | null) =>
  !!b &&
  a.mailbox === b.mailbox &&
  a.label === b.label &&
  a.messageId === b.messageId &&
  a.account === b.account &&
  a.focusId === b.focusId;

export function nextLocation(from: MailLoc | null, change: Partial<MailLoc>): MailLoc | null {
  const mailbox = change.mailbox ?? from?.mailbox;
  const label = change.label ?? from?.label;
  if (!mailbox || !label) return null;

  const list = from?.mailbox === mailbox && from.label === label ? from : null;
  const messageId = change.messageId === undefined ? (list?.messageId ?? null) : change.messageId;
  if (!messageId) return { mailbox, label, messageId: null, account: null, focusId: null };
  const item = list?.messageId === messageId ? list : null;
  const account = change.account === undefined ? (item?.account ?? null) : change.account;
  const focus = item?.account === account ? item.focusId : null;
  const focusId = change.focusId === undefined ? focus : change.focusId;
  return { mailbox, label, messageId, account, focusId };
}

export function locationHref(next: MailLoc) {
  return hrefOf(next.mailbox, next.label, next.messageId, {
    account: next.account && next.account !== next.mailbox ? next.account : undefined,
    message: next.focusId ?? undefined,
  });
}
