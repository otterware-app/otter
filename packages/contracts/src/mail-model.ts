import type { SharedMailAccess } from "./microsoft.ts";
import type {
  AliasMailbox,
  ImapSettings,
  MailCapabilities,
  MailProviderKind,
  ResourceKind,
} from "./index.ts";
import type { AliasPictures } from "./relay.ts";

export interface MailAccount {
  id: string;
  email: string;
  name: string;
  /** Absent in accounts stored before IMAP: Gmail. */
  provider?: MailProviderKind;
  imap?: ImapSettings;
  /** Device-local Microsoft consent and the connection used by a shared mailbox. */
  sharedMail?: SharedMailAccess;
  sharedVia?: string;
  graphUserId?: string;
  sharedFolders?: string[];
  /** What the mailbox can do; set by gmail:listAccounts, never stored. */
  capabilities?: MailCapabilities;
  picture?: string;
  displayName?: string;
  color?: string;
  /** Shown instead of `picture`, which Google's profile refresh rewrites; it never touches this. */
  customPicture?: string;
  signature?: string;
  signatureInGmail?: boolean;
  /** The other addresses it sends from (`capabilities.sendAs`); never its own. */
  sendAs?: string[];
  /** Those of `sendAs` shown as mailboxes of their own (IMAP). */
  aliasMailboxes?: AliasMailbox[];
  /** Pictures chosen for its alias mailboxes, kept by address (lower-cased) even while one is off. */
  aliasPictures?: AliasPictures;
  /** No usable Google sign-in; set by gmail:listAccounts, never stored. */
  signedOut?: boolean;
  /**
   * What its Google or Microsoft sign-in was granted (only those services' scopes were asked
   * for). Absent: every one, as for accounts added before services were chosen, and IMAP's mail.
   */
  services?: ResourceKind[];
}

export interface MailLabel {
  id: string;
  name: string;
  type: "system" | "user";
  unread?: number;
  total?: number;
  color?: { backgroundColor: string; textColor: string };
}

export interface MessageSummary {
  id: string;
  /** Owning account — populated on reads so combined (cross-account) views can route. */
  accountId?: string;
  threadId: string;
  fromName: string;
  fromEmail: string;
  to: string;
  /** Absent where the summary doesn't carry it (Gmail's and Outlook's lists): the detail does. */
  cc?: string;
  subject: string;
  snippet: string;
  date: number;
  unread: boolean;
  starred: boolean;
  labelIds: string[];
  hasAttachments: boolean;
  /** In Drafts, the conversation has a non-draft message even when the subject was edited. */
  draftInThread?: boolean;
  threadCount?: number;
  threadUnread?: boolean;
  threadStarred?: boolean;
  threadLabelIds?: string[];
  /** Who wrote the conversation: each sender once, the latest last; its drafts left out. */
  threadSenders?: { name: string; email: string }[];
  /** RFC 2822 reply headers — captured on Gmail fetches and persisted, never returned by store reads. */
  messageIdHeader?: string;
  referencesHeader?: string;
  /**
   * The addresses the server delivered this copy to, lower-cased (IMAP: the topmost
   * Original-Recipient, Delivered-To and X-Original-To). Never returned by store reads.
   */
  deliveredTo?: string[];
  /**
   * A draft's version where its id survives edits (Outlook's changeKey): a new one means the
   * cached body is stale.
   */
  draftRevision?: string;
}

export interface MessageDetail extends MessageSummary {
  bodyHtml: string | null;
  bodyText: string | null;
  bcc?: string;
  /** Reply-To: where the sender asked replies to go, instead of From. */
  replyTo?: string;
  attachments: {
    id: string;
    filename: string;
    contentId?: string;
    mimeType: string;
    size: number;
  }[];
}

export const MAX_ATTACHMENT_TOTAL_BYTES = 25 * 1024 * 1024;

/** Outgoing mail uses standard base64. */
export interface ComposeAttachment {
  key?: string;
  name: string;
  mimeType: string;
  size: number;
  base64: string;
}

export interface ContactSuggestion {
  name: string;
  email: string;
}

export const ALL_MAIL_LABEL_ID = "ALL_MAIL";

export interface SyncStatus {
  accountId: string;
  syncing: boolean;
  phase: "idle" | "labels" | "full" | "incremental";
  synced: number;
  total: number | null;
  lastSyncAt: number | null;
  fullSyncDone: boolean;
  error: string | null;
  signInNeeded: boolean;
  download: { done: number; total: number } | null;
  revision: number;
}

/**
 * One mailbox's part of a combined list: its mail with every label in `allOf` and none in
 * `noneOf`; with `alias` (an alias mailbox's address, lower-cased), only that alias mailbox's.
 */
export interface CombinedRule {
  accountId: string;
  allOf: string[];
  noneOf: string[];
  alias?: string;
}

export type QuoteContext = {
  text: string;
  account: string;
  accountId: string;
  threadId: string;
  subject: string;
  messageId: string;
};
