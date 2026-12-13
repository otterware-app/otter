import { capabilitiesOf } from "@otter/client/mail/capabilities";
import { CUSTOM_MAILBOX_FOLDERS, type CustomMember } from "@otter/client/mail/custom-mailboxes";
import { ALL_MAIL_LABEL_ID, ARCHIVE_LABEL_ID } from "@otter/client/mail/label-names";
import type { MessageSummary } from "@otter/client/mail/types";

export const lookId = ({ account, alias }: CustomMember) => alias?.id ?? account.id;

/** Its own folder in the mailbox a member is: Gmail keeps what left the Inbox in All Mail. */
export const ownFolder = ({ account }: CustomMember, folder: string) =>
  folder === ARCHIVE_LABEL_ID && !capabilitiesOf(account).archiveFolder
    ? ALL_MAIL_LABEL_ID
    : folder;

/**
 * A conversation's mailbox: its account's own, as on the Mac and the web, even when it came
 * through an alias mailbox (two of one account's can both have it); replies then go from the
 * address it was sent to.
 */
export const memberOf = (
  members: CustomMember[],
  message: MessageSummary,
): CustomMember | undefined => {
  const member = members.find(({ account }) => account.id === message.accountId);
  return member && { account: member.account };
};

/** The folder a custom mailbox shows: one it has, else its Inbox. */
export const customFolder = (label: string) =>
  (CUSTOM_MAILBOX_FOLDERS as readonly string[]).includes(label) ? label : "INBOX";
