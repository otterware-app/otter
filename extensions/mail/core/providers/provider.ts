import type { ErrorKind, Lane, Opened } from "@otter/runtime/connections/requests";
export {
  SyncCancelled,
  type ErrorKind,
  type Lane,
  type Opened,
} from "@otter/runtime/connections/requests";
/**
 * Where a mailbox's mail comes from. Handlers and the sync engine talk to a
 * MailProvider, never to Gmail, IMAP or Outlook themselves; everything above it (the
 * cache, lists, the UI) sees mail the same way: messages carrying labels
 * (contracts' mail.ts, docs/imap.md).
 *
 * Members only some providers have are optional; the UI gates on
 * `capabilities`, never on the provider.
 */

import type { MailCapabilities, MailProviderKind } from "@otter/contracts";

import type {
  ComposeAttachment,
  MailLabel,
  MessageDetail,
  MessageSummary,
  SyncStatus,
} from "@otter/contracts/mail-model";

export interface SyncContext {
  update(patch: Partial<SyncStatus>): void;
  bumpRevision(): void;
  /** Throws a SyncCancelled once the account was removed; call before every cache write. */
  assertActive(): void;
  newMail(messages: MessageSummary[]): Promise<void>;
}

export type LabelChange = { addLabelIds?: string[]; removeLabelIds?: string[] };

export type OutgoingMail = {
  /** One of the mailbox's other addresses (`sendAs`) to send from; absent: its own. */
  from?: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  body: string;
  bodyHtml?: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string;
  attachments?: ComposeAttachment[];
};

export type DraftSave = OutgoingMail & {
  draftId?: string;
  expectRevision?: string;
};

/** A provider may stage a new message before submitting it. Keep that id covered by the same receipt. */
export type SubmissionContext = {
  expectRevision?: string;
  savedRevision?: string;
  linkDraft?(id: string, sourceRevision?: string): void;
};

export class DraftChanged extends Error {}

/** A send that may have gone out: the request was made, its answer never came. */
export class SendUncertain extends Error {
  /** The draft that may have gone, when the send made one (Outlook). */
  readonly draftId?: string;

  constructor(options?: { cause?: unknown; draftId?: string }) {
    super("May have been sent. Check Sent before sending again.", { cause: options?.cause });
    this.name = "SendUncertain";
    this.draftId = options?.draftId;
  }
}

export type ScheduleOutcome = "cancelled" | "sent";

export interface MailProvider {
  readonly kind: MailProviderKind;
  readonly capabilities: MailCapabilities;

  isSignedIn(accountId: string): boolean;
  readonly signedOutMessage: string;
  removeAccount?(accountId: string): Promise<void>;

  sync(accountId: string, ctx: SyncContext): Promise<void>;
  /**
   * Whether there's long work to do on the whole mailbox (Gmail: the first
   * sync, or re-reading it after the history feed expired). The engine runs
   * `backfill` for it in its own lane, so syncs keep bringing new mail.
   */
  needsBackfill?(accountId: string): boolean;
  /** Does that work; resolves once there's none left. Safe to stop and run again. */
  backfill?(accountId: string, ctx: SyncContext): Promise<void>;
  background<T>(lane: Lane, fn: () => Promise<T>): Promise<T>;
  isCoolingDown?(accountId: string): boolean;
  errorKind(err: unknown): ErrorKind | null;
  describeError(err: unknown): string;

  watchViaRelay?(accountId: string, topic: string): Promise<boolean>;
  /** Otherwise the device watches itself (IMAP IDLE): `onChange` on news; returns a stop. */
  watch?(accountId: string, onChange: () => void): () => void | Promise<void>;

  listLabels(accountId: string): Promise<MailLabel[]>;
  /** Resolves a message's current id when moves change ids (IMAP). */
  currentMessageId?(accountId: string, messageId: string): string;
  getSummaries(accountId: string, messageIds: string[]): Promise<MessageSummary[]>;
  getMessage(
    accountId: string,
    messageId: string,
    opened?: Opened,
    lane?: Lane,
  ): Promise<MessageDetail>;
  getThread?(accountId: string, threadId: string): Promise<MessageDetail[]>;
  /** Where the conversation opens in the provider's own web app; absent: it has none (IMAP). */
  webLink?(accountId: string, threadId: string, messageId: string): Promise<string | null>;
  fetchAttachment(accountId: string, messageId: string, attachmentId: string): Promise<Uint8Array>;
  getReplyHeaders(
    accountId: string,
    messageId: string,
  ): Promise<{ messageIdHeader: string | null; referencesHeader: string | null }>;
  getUnsubscribeHeaders(
    accountId: string,
    messageId: string,
  ): Promise<{ listUnsubscribe: string; oneClick: boolean }>;
  listIds?(
    accountId: string,
    params: { labelIds?: string[]; pageToken?: string; maxResults?: number; spamTrash?: boolean },
  ): Promise<{ ids: string[]; nextPageToken?: string }>;
  /** The server's own search (Gmail's operators). Without it, search reads the local index. */
  search?(
    accountId: string,
    q: string,
    pageToken: string | undefined,
    maxResults: number,
  ): Promise<{
    refs: { id: string; threadId: string }[];
    nextPageToken?: string;
    resultSizeEstimate: number;
  }>;

  modifyMessage(accountId: string, messageId: string, change: LabelChange): Promise<void>;
  /**
   * `from`: the folder the conversation was acted on from, where Archive is a folder;
   * which of its messages the change takes is contracts' `inThreadChange`.
   */
  modifyThread(
    accountId: string,
    threadId: string,
    change: LabelChange,
    from?: string,
  ): Promise<void>;
  trashMessage(accountId: string, messageId: string): Promise<void>;
  trashThread(accountId: string, threadId: string, from?: string): Promise<void>;
  untrashMessage(accountId: string, messageId: string): Promise<MessageSummary[]>;
  untrashThread(accountId: string, threadId: string): Promise<MessageSummary[]>;
  markRead(accountId: string, messageIds: string[]): Promise<void>;
  deleteForever(accountId: string, messageIds: string[]): Promise<void>;
  emptyFolder(accountId: string, labelId: "SPAM" | "TRASH", cachedIds: string[]): Promise<string[]>;

  createLabel(accountId: string, name: string): Promise<MailLabel>;
  updateLabel(
    accountId: string,
    params: {
      labelId: string;
      name?: string;
      color?: { backgroundColor: string; textColor: string };
    },
  ): Promise<void>;
  deleteLabel(accountId: string, labelId: string): Promise<void>;

  send(
    accountId: string,
    mail: OutgoingMail,
    context?: SubmissionContext,
  ): Promise<{ messageId?: string }>;
  /** Sends the composer's payload, preserving any newer remote revision of the draft. */
  sendDraft(
    accountId: string,
    draftId: string,
    mail: OutgoingMail,
    context?: SubmissionContext,
  ): Promise<{ messageId?: string }>;
  /** The returned id names the held message, which can differ from the composer's draft. */
  scheduleSend?(
    accountId: string,
    mail: OutgoingMail,
    sendAt: number,
    draftId?: string,
    context?: SubmissionContext,
  ): Promise<{ messageId: string }>;
  cancelScheduledSend?(accountId: string, messageId: string): Promise<ScheduleOutcome>;
  sendRaw(accountId: string, raw: string, threadId?: string): Promise<void>;

  saveDraft(
    accountId: string,
    draft: DraftSave,
  ): Promise<{ draftId: string; messageId?: string; threadId?: string; revision?: string }>;
  deleteDraft(
    accountId: string,
    draftId: string,
    expectRevision?: string,
  ): Promise<{ messageId?: string }>;
  getDraftVersion(accountId: string, draftId: string): Promise<string | null>;
  getDraftRevision?(accountId: string, draftId: string): Promise<string | null>;
  findDraftId(accountId: string, messageId: string, threadId?: string): Promise<string | null>;

  signatures?: {
    get(accountId: string, email: string): Promise<string>;
    set(accountId: string, email: string, html: string): Promise<string>;
  };

  sendAs?(accountId: string, email: string): Promise<string[]>;
}
