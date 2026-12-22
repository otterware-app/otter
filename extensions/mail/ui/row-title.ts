import { draftRecipients, senderFirstName, senderLabel } from "../client/address.ts";
import type { MessageSummary } from "../client/types.ts";

type RowTitle = {
  name: string;
  picture: { name: string; email: string };
  draftKind?: "Forward" | "Reply" | "New";
};

export function rowTitle(
  message: MessageSummary,
  accountId: string,
  ownAddresses: string[],
  inDrafts: boolean,
): RowTitle {
  const writers = message.threadSenders ?? [];
  const isMe = (email: string) => ownAddresses.some((a) => a.toLowerCase() === email.toLowerCase());
  const lastOtherWriter = writers.findLast((w) => !isMe(w.email)) ?? {
    name: message.fromName,
    email: message.fromEmail,
  };
  const isDraft = message.labelIds.includes("DRAFT");
  if (isDraft && (inDrafts || writers.length === 0)) {
    const { first, label } = draftRecipients(message.to);
    return {
      name: label ? `to ${label}` : "",
      picture: first?.email ? first : lastOtherWriter,
      draftKind: draftKind(message),
    };
  }
  return {
    name:
      writerNames(writers, isMe, accountId) ||
      senderLabel(message.fromName, message.fromEmail, accountId),
    picture: lastOtherWriter,
  };
}

function writerNames(
  writers: NonNullable<MessageSummary["threadSenders"]>,
  isMe: (email: string) => boolean,
  accountId: string,
): string {
  if (writers.length === 1) return senderLabel(writers[0].name, writers[0].email, accountId);
  const names = writers.map((w) => (isMe(w.email) ? "me" : senderFirstName(w.name, w.email)));
  const firstAndLatest = names.length > 3 ? [names[0], "…", ...names.slice(-2)] : names;
  return firstAndLatest.join(", ");
}

function draftKind(message: MessageSummary): RowTitle["draftKind"] {
  const subject = message.subject ?? "";
  if (/^\s*(fw|fwd):/i.test(subject)) return "Forward";
  const answers = message.draftInThread || !!message.threadSenders?.length;
  return answers || /^\s*re:/i.test(subject) ? "Reply" : "New";
}
