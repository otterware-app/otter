import type { AliasMailbox, MailSchedule, ResourceKind, ImapSettings } from "./index.ts";
import type {
  ContactSuggestion,
  MailAccount,
  MailLabel,
  MessageDetail,
  SyncStatus,
  ComposeAttachment,
  MessageSummary,
  CombinedRule,
} from "./mail-model.ts";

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

type AccountRef = { accountId: string };
type ThreadRef = AccountRef & { threadId: string };
type MessageRef = AccountRef & { messageId: string };
export type LabelWrite = { ok: true; pending?: boolean };

export type SenderAvatarResult = { dataUrl: string | null; isLogo?: boolean };

export interface MailOperations {
  listAccounts(): MailAccount[];
  listSharedFolders(params: AccountRef): { path: string; included: boolean }[];
  setSharedFolder(params: AccountRef & { path: string; enabled: boolean }): void;
  listSharedMailboxes(params: AccountRef & { pageToken?: string }): {
    mailboxes: { email: string; name: string; userId: string }[];
    pageToken?: string;
  };
  addSharedMailbox(params: AccountRef & { email: string; userId?: string }): MailAccount;
  addAccount(params?: { email?: string; services?: ResourceKind[] }): MailAccount | null;
  refreshSignatures(): void;
  cancelAddAccount(): void;
  addOutlookAccount(params?: { email?: string; services?: ResourceKind[] }): MailAccount | null;
  mailProviders(): { outlook: boolean };
  discoverImap(params: { email: string }): ImapSettings | null;
  addImapAccount(params: AddImapAccountParams): MailAccount;
  signInImap(params: { accountId: string; password: string }): void;
  removeAccount(params: AccountRef): { ok: boolean };
  updateAccount(params: UpdateAccountParams): MailAccount;
  suggestSendAs(params: AccountRef): string[];
  listLabels(params: { accountId: string; alias?: string }): MailLabel[];
  createLabel(params: { accountId: string; name: string }): MailLabel;
  updateLabel(params: {
    accountId: string;
    labelId: string;
    name?: string;
    color?: { backgroundColor: string; textColor: string };
  }): { ok: boolean };
  deleteLabel(params: { accountId: string; labelId: string }): { ok: boolean };
  listMessages(params: ListMessagesParams): ListMessagesResult;
  listCombinedMessages(params: ListCombinedMessagesParams): ListMessagesResult;
  search(params: {
    q: string;
    accountIds: string[];
    cursors?: Record<string, string | null>;
    localOnly?: boolean;
  }): MailSearchResult;
  searchMessages(params: SearchMessagesParams): ListMessagesResult;
  countCombinedMessages(params: { rules: CombinedRule[] }): CombinedCounts;
  getCachedMessages(params: {
    items: Array<{ accountId: string; messageId: string; threadId?: string }>;
    alias?: string;
  }): {
    messages: Array<{ accountId: string; messageId: string; detail: MessageDetail }>;
    threads: Array<{ accountId: string; threadId: string; messages: MessageSummary[] }>;
  };
  getCachedLabelIds(params: MessageRef): string[] | null;
  getMessage(params: MessageRef & { prefetch?: boolean }): MessageDetail | null;
  getWebLink(params: { accountId: string; threadId: string; messageId: string }): string | null;
  modifyMessage(params: ModifyMessageParams): LabelWrite;
  trashMessage(params: MessageRef): LabelWrite;
  getThread(params: ThreadRef & GetThreadOptions & { alias?: string }): MessageSummary[];
  modifyThread(params: ModifyThreadParams): LabelWrite;
  trashThread(params: { accountId: string; threadId: string; from?: string }): LabelWrite;
  discardThreadDrafts(params: MessageRef): { ok: boolean };
  untrashThread(params: ThreadRef): LabelWrite;
  untrashMessage(params: MessageRef): LabelWrite;
  deleteThreadsForever(params: { accountId: string; threadIds: string[] }): { ok: boolean };
  markLabelRead(params: { accountId: string; labelId: string }): { count: number };
  emptyFolder(params: { accountId: string; labelId: "SPAM" | "TRASH" }): { deleted: number };
  getUnsubscribe(params: { accountId: string; messageId: string; fromEmail: string }): {
    method: "oneClick" | "mailto" | "web";
    target: string;
    unsubscribed: boolean;
  } | null;
  unsubscribe(params: MessageRef): { done: true } | { openUrl: string };
  listSchedules(): MailSchedule[];
  cancelSchedule(params: { id: string }): "cancelled" | "sent" | undefined;
  snoozeThread(params: { accountId: string; threadId: string; dueAt: number }): void;
  sendMessage(params: SendMessageParams): SendResult;
  scheduleMessage(params: SendMessageParams & { scheduledAt: number }): SendResult;
  saveDraft(params: SaveDraftParams): SaveDraftResult;
  getDraftForSession(params: {
    accountId: string;
    sessionKey: string;
  }): { draftId: string; messageId: string } | null;
  getDraftVersion(params: { accountId: string; draftId: string }): {
    messageId: string | null;
    revision?: string | null;
  };
  loadDraftVersion(params: {
    accountId: string;
    draftId: string;
    messageId: string;
  }): MessageDetail;
  deleteDraft(params: DeleteDraftParams): { ok: boolean };
  getDraftForMessage(params: MessageRef): {
    draftId: string | null;
    gone?: true;
  };
  getAttachment(params: GetAttachmentParams): GetAttachmentResult;
  getAttachmentData(params: GetAttachmentDataParams): { base64: string; size: number };
  openComposeAttachment(params: { name: string; base64: string }): { ok: boolean };
  proxyImage(params: { url: string }): { dataUrl: string | null };
  openAttachment(params: AttachmentFileParams): { ok: boolean };
  pickAttachments(params: { existingBytes: number }): PickAttachmentsResult;
  suggestContacts(params: { q: string; limit?: number }): ContactSuggestion[];
  syncAccount(params: AccountRef): SyncStatus;
  getSyncStatus(params: AccountRef): SyncStatus;
  getSenderAvatar(params: { accountId: string; email: string }): SenderAvatarResult;
}
