import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type { ErrorKind, Opened } from "@otter/runtime/connections/requests";
export { SyncCancelled, type ErrorKind, type Opened } from "@otter/runtime/connections/requests";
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
  newMail(messages: MessageSummary[]): Effect.Effect<void, Error>;
}

export type LabelChange = { addLabelIds?: string[]; removeLabelIds?: string[] };

export type LabelEdit = {
  labelId: string;
  name?: string;
  color?: { backgroundColor: string; textColor: string };
};

export type ReplyHeaders = { messageIdHeader: string | null; referencesHeader: string | null };
export type UnsubscribeHeaders = { listUnsubscribe: string; oneClick: boolean };
export type FoundMail = {
  refs: { id: string; threadId: string }[];
  nextPageToken?: string;
  resultSizeEstimate: number;
};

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
  linkDraft?(id: string, sourceRevision?: string): Effect.Effect<void, Error>;
};

/** The provider's copy is no longer the one the caller edited. */
export class DraftChanged extends Data.TaggedError("DraftChanged")<{}> {}

/** The mailbox's grant is from before Otter asked to edit its settings. */
export class SignatureNotAllowed extends Data.TaggedError("SignatureNotAllowed")<{
  cause?: unknown;
}> {
  override readonly message =
    "Otter needs permission to change this account's Gmail settings. Sign in to it again to allow it.";
}

/** A send that may have gone out: the request was made, its answer never came. */
export class SendUncertain extends Data.TaggedError("SendUncertain")<{
  cause?: unknown;
  /** The draft that may have gone, when the send made one (Outlook). */
  draftId?: string;
}> {
  override readonly message = "May have been sent. Check Sent before sending again.";

  constructor(options: { cause?: unknown; draftId?: string } = {}) {
    super(options);
  }
}

export type ScheduleOutcome = "cancelled" | "sent";

export type SavedDraft = {
  draftId: string;
  messageId?: string;
  threadId?: string;
  revision?: string;
};

type Sent = Effect.Effect<{ messageId?: string }, Error | SendUncertain>;

export interface MailProvider {
  readonly kind: MailProviderKind;
  readonly capabilities: MailCapabilities;

  isSignedIn(accountId: string): boolean;
  readonly signedOutMessage: string;
  removeAccount?(accountId: string): Effect.Effect<void, Error>;

  sync(accountId: string, ctx: SyncContext): Effect.Effect<void, Error>;
  /**
   * Whether there's long work to do on the whole mailbox (Gmail: the first
   * sync, or re-reading it after the history feed expired). The engine runs
   * `backfill` for it in its own lane, so syncs keep bringing new mail.
   */
  needsBackfill?(accountId: string): Effect.Effect<boolean, Error>;
  /** Does that work; resolves once there's none left. Safe to stop and run again. */
  backfill?(accountId: string, ctx: SyncContext): Effect.Effect<void, Error>;
  isCoolingDown?(accountId: string): boolean;
  errorKind(err: unknown): ErrorKind | null;
  describeError(err: unknown): string;

  watchViaRelay?(accountId: string, topic: string): Effect.Effect<boolean, Error>;
  /** Otherwise the device watches itself (IMAP IDLE): `onChange` on news; returns a stop. */
  watch?(accountId: string, onChange: () => void): () => Effect.Effect<void>;

  listLabels(accountId: string): Effect.Effect<MailLabel[], Error>;
  /** Resolves a message's current id when moves change ids (IMAP). */
  currentMessageId?(accountId: string, messageId: string): string;
  getSummaries(accountId: string, messageIds: string[]): Effect.Effect<MessageSummary[], Error>;
  getMessage(
    accountId: string,
    messageId: string,
    opened?: Opened,
  ): Effect.Effect<MessageDetail, Error>;
  getThread?(accountId: string, threadId: string): Effect.Effect<MessageDetail[], Error>;
  /** Where the conversation opens in the provider's own web app; absent: it has none (IMAP). */
  webLink?(
    accountId: string,
    threadId: string,
    messageId: string,
  ): Effect.Effect<string | null, Error>;
  fetchAttachment(
    accountId: string,
    messageId: string,
    attachmentId: string,
  ): Effect.Effect<Uint8Array, Error>;
  getReplyHeaders(accountId: string, messageId: string): Effect.Effect<ReplyHeaders, Error>;
  getUnsubscribeHeaders(
    accountId: string,
    messageId: string,
  ): Effect.Effect<UnsubscribeHeaders, Error>;
  listIds?(
    accountId: string,
    params: { labelIds?: string[]; pageToken?: string; maxResults?: number; spamTrash?: boolean },
  ): Effect.Effect<{ ids: string[]; nextPageToken?: string }, Error>;
  /** The server's own search (Gmail's operators). Without it, search reads the local index. */
  search?(
    accountId: string,
    q: string,
    pageToken: string | undefined,
    maxResults: number,
  ): Effect.Effect<FoundMail, Error>;

  modifyMessage(
    accountId: string,
    messageId: string,
    change: LabelChange,
  ): Effect.Effect<void, Error>;
  /**
   * `from`: the folder the conversation was acted on from, where Archive is a folder;
   * which of its messages the change takes is contracts' `inThreadChange`.
   */
  modifyThread(
    accountId: string,
    threadId: string,
    change: LabelChange,
    from?: string,
  ): Effect.Effect<void, Error>;
  trashMessage(accountId: string, messageId: string): Effect.Effect<void, Error>;
  trashThread(accountId: string, threadId: string, from?: string): Effect.Effect<void, Error>;
  untrashMessage(accountId: string, messageId: string): Effect.Effect<MessageSummary[], Error>;
  untrashThread(accountId: string, threadId: string): Effect.Effect<MessageSummary[], Error>;
  markRead(accountId: string, messageIds: string[]): Effect.Effect<void, Error>;
  deleteForever(accountId: string, messageIds: string[]): Effect.Effect<void, Error>;
  emptyFolder(
    accountId: string,
    labelId: "SPAM" | "TRASH",
    cachedIds: string[],
  ): Effect.Effect<string[], Error>;

  createLabel(accountId: string, name: string): Effect.Effect<MailLabel, Error>;
  updateLabel(accountId: string, edit: LabelEdit): Effect.Effect<void, Error>;
  deleteLabel(accountId: string, labelId: string): Effect.Effect<void, Error>;

  // The submission itself is never interrupted: a server may already have accepted it.
  send(accountId: string, mail: OutgoingMail, context?: SubmissionContext): Sent;
  /** Sends the composer's payload, preserving any newer remote revision of the draft. */
  sendDraft(
    accountId: string,
    draftId: string,
    mail: OutgoingMail,
    context?: SubmissionContext,
  ): Sent;
  /** The returned id names the held message, which can differ from the composer's draft. */
  scheduleSend?(
    accountId: string,
    mail: OutgoingMail,
    sendAt: number,
    draftId?: string,
    context?: SubmissionContext,
  ): Effect.Effect<{ messageId: string }, Error | SendUncertain>;
  cancelScheduledSend?(
    accountId: string,
    messageId: string,
  ): Effect.Effect<ScheduleOutcome, Error | SendUncertain>;
  sendRaw(
    accountId: string,
    raw: string,
    threadId?: string,
  ): Effect.Effect<void, Error | SendUncertain>;

  saveDraft(accountId: string, draft: DraftSave): Effect.Effect<SavedDraft, Error | DraftChanged>;
  deleteDraft(
    accountId: string,
    draftId: string,
    expectRevision?: string,
  ): Effect.Effect<{ messageId?: string }, Error | DraftChanged>;
  getDraftVersion(accountId: string, draftId: string): Effect.Effect<string | null, Error>;
  getDraftRevision?(accountId: string, draftId: string): Effect.Effect<string | null, Error>;
  findDraftId(accountId: string, messageId: string): Effect.Effect<string | null, Error>;

  signatures?: {
    get(accountId: string, email: string): Effect.Effect<string, Error>;
    set(
      accountId: string,
      email: string,
      html: string,
    ): Effect.Effect<string, Error | SignatureNotAllowed>;
  };

  sendAs?(accountId: string, email: string): Effect.Effect<string[], Error>;
}
