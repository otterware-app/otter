import { getAccountColor, getAccountDisplayName } from "@otter/client/account-style";
import type { MailAccount, MailLabel, MessageSummary, CombinedRule } from "./types.ts";

export type ResolveLabel = (
  accountId: string | undefined,
  labelId: string,
) => MailLabel | undefined;

/** A folder of a custom mailbox: `name` is the folder's. */
export type CombinedList = { id: string; name: string; rules: CombinedRule[] };

/** Whose a row is, shown by the date in a list across mailboxes. */
export type CombinedMeta = { accountName: string; accountColor: string };

export function rowLabels(message: MessageSummary): string[] {
  return message.threadLabelIds ?? message.labelIds;
}

/** A conversation with mail in both Junk and the Inbox (a junked sender wrote again) is junk only in the Junk view. */
export function isJunk(labels: string[], inJunkView: boolean): boolean {
  return labels.includes("SPAM") && (inJunkView || !labels.includes("INBOX"));
}

export function resolveCombinedMeta(
  message: MessageSummary,
  combined: CombinedList | null,
  accounts: MailAccount[],
): CombinedMeta | null {
  if (!combined || !message.accountId || combined.rules.length < 2) return null;
  const account = accounts.find((a) => a.id === message.accountId);
  if (!account) return null;
  return { accountName: getAccountDisplayName(account), accountColor: getAccountColor(account) };
}

export type MessageDay = { day: number; messages: MessageSummary[] };

export function groupMessagesByDay(messages: MessageSummary[]): MessageDay[] {
  const days = new Map<number, MessageDay>();
  for (const message of messages) {
    const day = new Date(message.date).setHours(0, 0, 0, 0);
    let group = days.get(day);
    if (!group) {
      group = { day, messages: [] };
      days.set(day, group);
    }
    group.messages.push(message);
  }
  return [...days.values()].sort((a, b) => b.day - a.day);
}
