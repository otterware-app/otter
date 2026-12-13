import { ARCHIVE_LABEL_ID } from "@otter/contracts";
import { getAccountDisplayName } from "@otter/client/account-style";
import type { AliasMailboxEntry } from "./alias-mailboxes.ts";
import { capabilitiesOf } from "./capabilities.ts";
import type { CombinedRule, MailAccount } from "./types.ts";

/**
 * A mailbox of the user's own: the mail of every account, or of the mailboxes it names (account
 * ids and alias mailboxes' ids), folder by folder.
 */
export type CustomMailbox = {
  id: string;
  name: string;
  color?: string;
  mailboxes: "all" | string[];
};

export const CUSTOM_MAILBOX_FOLDERS = [
  "INBOX",
  "STARRED",
  "SENT",
  "DRAFT",
  ARCHIVE_LABEL_ID,
  "SPAM",
  "TRASH",
] as const;

export const isCustomMailboxId = (id: string) => id.startsWith("c_");

export const newCustomMailboxId = () =>
  `c_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function parseCustomMailboxes(value: unknown): CustomMailbox[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): CustomMailbox[] => {
    const v = (item ?? {}) as Record<string, unknown>;
    if (typeof v.id !== "string" || !isCustomMailboxId(v.id) || typeof v.name !== "string") {
      return [];
    }
    const mailboxes = Array.isArray(v.mailboxes)
      ? v.mailboxes.filter((m): m is string => typeof m === "string")
      : "all";
    return [
      {
        id: v.id,
        name: v.name,
        ...(typeof v.color === "string" ? { color: v.color } : {}),
        mailboxes,
      },
    ];
  });
}

/** A mailbox that feeds a custom one: an account's, or one of its alias mailboxes. */
export type CustomMember = { account: MailAccount; alias?: AliasMailboxEntry };

/** `accounts` and `aliases`: those turned on. */
export function customMailboxMembers(
  mailbox: CustomMailbox,
  accounts: MailAccount[],
  aliases: AliasMailboxEntry[],
): CustomMember[] {
  if (mailbox.mailboxes === "all") return accounts.map((account) => ({ account }));
  return mailbox.mailboxes.flatMap((id): CustomMember[] => {
    const account = accounts.find((a) => a.id === id);
    if (account) return [{ account }];
    const alias = aliases.find((a) => a.id === id);
    return alias ? [{ account: alias.parent, alias }] : [];
  });
}

export const memberName = ({ account, alias }: CustomMember) =>
  alias?.name ?? getAccountDisplayName(account);

/**
 * One of its folders, from each mailbox. Archive is a folder where the mailbox has one; in
 * Gmail's, what has left the Inbox.
 */
export function customFolderRules(members: CustomMember[], folder: string): CombinedRule[] {
  return members.map(({ account, alias }) => ({
    accountId: account.id,
    ...(folder === ARCHIVE_LABEL_ID && !capabilitiesOf(account).archiveFolder
      ? { allOf: [], noneOf: ["INBOX", "SENT", "DRAFT"] }
      : { allOf: [folder], noneOf: [] }),
    ...(alias ? { alias: alias.id } : {}),
  }));
}

/** How it's drawn wherever a mailbox is: its initial on its color. */
export const customMailboxLook = (mailbox: CustomMailbox): MailAccount => ({
  id: mailbox.id,
  email: "",
  name: mailbox.name,
  ...(mailbox.color ? { color: mailbox.color } : {}),
});
