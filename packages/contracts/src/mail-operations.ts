import type { Operations } from "./rpc/schema.ts";
import type { Mail } from "./rpc/mail.ts";
import type { AliasMailbox, ImapSettings } from "./index.ts";
import type { ComposeAttachment, MessageSummary, CombinedRule } from "./mail-model.ts";

export type ListMessagesParams = {
  accountId: string;
  labelIds?: string[];
  alias?: string;
  pageToken?: string;
  maxResults?: number;
};

export type ListMessagesResult = {
  messages: MessageSummary[];
  nextPageToken?: string;
};

export type SearchMessagesParams = {
  q: string;
  accountId?: string;
  labelId?: string;
  rules?: CombinedRule[];
  unread?: boolean;
  starred?: boolean;
  important?: boolean;
  hasAttachments?: boolean;
  withinDays?: number;
  pageToken?: string;
  maxResults?: number;
};

export type ListCombinedMessagesParams = {
  rules: CombinedRule[];
  pageToken?: string;
  maxResults?: number;
};

export type CombinedCounts = { total: number; unread: number };

export type MailSearchResult = {
  messages: MessageSummary[];
  cursors?: Record<string, string | null>;
  estimate: number;
  offline?: boolean;
  /** Mailboxes whose search failed, left out of the results. */
  failed?: string[];
};

export type ModifyMessageParams = {
  accountId: string;
  messageId: string;
  addLabelIds?: string[];
  removeLabelIds?: string[];
};

export type ModifyThreadParams = {
  accountId: string;
  threadId: string;
  addLabelIds?: string[];
  removeLabelIds?: string[];
  /** The folder the list it was moved from shows (`actedFrom`). */
  from?: string;
};

export type GetThreadOptions = {
  hydrate?: boolean;
  fullThread?: boolean;
  messageId?: string;
};

type ComposerOwner = {
  /** Local copy that initiated the write. Null for standalone mail, absent on older clients. */
  owner?: string | null;
  /** An IMAP mailbox can change its login while retaining its account ID. */
  principal?: string;
};

export type SendMessageParams = ComposerOwner & {
  scheduledAt?: number;
  accountId: string;
  /** One of the mailbox's addresses (its own or `sendAs`); absent: its own. */
  from?: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  body: string;
  bodyHtml?: string;
  threadId?: string;
  replyToMessageId?: string;
  attachments?: ComposeAttachment[];
  /** The reviewed autosave. Outlook stages a private copy for submission. */
  sessionKey?: string;
  draftId?: string;
  expectRevision?: string;
};

export type DeleteDraftParams = ComposerOwner & {
  accountId: string;
  expectRevision?: string;
} & ({ draftId: string; sessionKey?: string } | { sessionKey: string; draftId?: string });

export type SaveDraftParams = ComposerOwner & {
  accountId: string;
  draftId?: string;
  /** Stable per composer: the backend serializes its saves and remembers its
      draft id, so a timed-out first save never leads to a duplicate draft. */
  sessionKey?: string;
  /** The draft version this edit is based on: the backend refuses to
      overwrite a newer one (changed elsewhere) and reports a conflict. */
  expectMessageId?: string;
  expectRevision?: string;
  from?: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  body: string;
  bodyHtml?: string;
  threadId?: string;
  attachments?: ComposeAttachment[];
};

export type SaveDraftResult =
  | { draftId: string; messageId?: string; threadId?: string; revision?: string }
  /** Edited elsewhere since `expectMessageId`: nothing was saved. */
  | { conflict: true; draftId: string; messageId: string; revision?: string }
  /** Sent or deleted elsewhere: nothing was saved. */
  | { gone: true; draftId: string };

export type GetAttachmentParams = {
  accountId: string;
  messageId: string;
  attachmentId: string;
  filename: string;
  mimeType: string;
};

export type GetAttachmentResult = { saved: boolean };

export type GetAttachmentDataParams = {
  accountId: string;
  messageId: string;
  attachmentId: string;
};

export type PickAttachmentsResult = { attachments: ComposeAttachment[]; error?: string };

export type AttachmentFileParams = {
  accountId: string;
  messageId: string;
  attachmentId: string;
  filename: string;
};

export type UpdateAccountParams = {
  accountId: string;
  displayName?: string;
  color?: string;
  customPicture?: string;
  /** One alias mailbox's picture; "" removes it. */
  aliasPicture?: { address: string; picture: string };
  signature?: string;
  /** The IMAP mailbox's other addresses it sends from (`capabilities.sendAs === "device"`). */
  sendAs?: string[];
  aliasMailboxes?: AliasMailbox[];
};

export type { NotificationsMode, SettingsPatch, SyncSettings } from "./settings.ts";

export type SendResult =
  | { status: "sent"; messageId?: string }
  | { status: "scheduled" }
  | { status: "pending" }
  | { status: "uncertain" };

export type AddImapAccountParams = {
  email: string;
  name?: string;
  password: string;
  imap: ImapSettings;
};

export type LabelWrite = { ok: true; pending?: boolean };

export type SenderAvatarResult = { dataUrl: string | null; isLogo?: boolean };

export type MailOperations = Operations<typeof Mail>;
