import { isDraftRow } from "../client/list-keys.ts";
import type { ModifyMessageParams, ModifyThreadParams } from "@otter/contracts/mail-operations";
import type { MessageSummary } from "../client/types.ts";

export type MailTarget = {
  accountId: string;
  messageId: string;
  threadId?: string;
  from?: string;
};

export function rowTarget(row: MessageSummary, accountId: string, from?: string) {
  return {
    accountId: row.accountId ?? accountId,
    messageId: row.id,
    threadId: isDraftRow(row) ? undefined : row.threadId || row.id,
    from,
  };
}

export type LabelAction =
  | "read"
  | "unread"
  | "flag"
  | "unflag"
  | "inbox"
  | "junk"
  | "notJunk"
  | { archiveFrom: string };

export function labelEdit(
  { accountId, messageId, threadId, from }: MailTarget,
  action: LabelAction,
): ModifyThreadParams | ModifyMessageParams {
  // A single unread or flagged message lights up the whole conversation.
  // Clear the marker across the thread, but set it only on the chosen message.
  if (action === "unread" || action === "flag") {
    return { accountId, messageId, addLabelIds: [action === "unread" ? "UNREAD" : "STARRED"] };
  }
  const target = threadId ? { accountId, threadId } : { accountId, messageId };
  if (action === "read" || action === "unflag") {
    return { ...target, removeLabelIds: [action === "read" ? "UNREAD" : "STARRED"] };
  }
  const folderTarget = threadId ? { accountId, threadId, from } : { accountId, messageId };
  if (action === "inbox") return { ...folderTarget, addLabelIds: ["INBOX"] };
  if (typeof action === "object") return { ...folderTarget, removeLabelIds: [action.archiveFrom] };
  return {
    ...folderTarget,
    addLabelIds: [action === "junk" ? "SPAM" : "INBOX"],
    removeLabelIds: [action === "junk" ? "INBOX" : "SPAM"],
  };
}
