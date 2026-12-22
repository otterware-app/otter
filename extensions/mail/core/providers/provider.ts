import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type { ErrorKind, Opened } from "@otter/runtime/connections/requests";
export { SyncCancelled, type ErrorKind, type Opened } from "@otter/runtime/connections/requests";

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

export type SubmissionContext = {
  expectRevision?: string;
  savedRevision?: string;
  linkDraft?(id: string, sourceRevision?: string): Effect.Effect<void, Error>;
};

export class DraftChanged extends Data.TaggedError("DraftChanged")<{}> {}

export class SignatureNotAllowed extends Data.TaggedError("SignatureNotAllowed")<{
  cause?: unknown;
}> {
  override readonly message =
    "Otter needs permission to change this account's Gmail settings. Sign in to it again to allow it.";
}

export class SendUncertain extends Data.TaggedError("SendUncertain")<{
  cause?: unknown;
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
  needsBackfill?(accountId: string): Effect.Effect<boolean, Error>;
  backfill?(accountId: string, ctx: SyncContext): Effect.Effect<void, Error>;
  isCoolingDown?(accountId: string): boolean;
  errorKind(err: unknown): ErrorKind | null;
  describeError(err: unknown): string;

  watchViaRelay?(accountId: string, topic: string): Effect.Effect<boolean, Error>;
  watch?(accountId: string, onChange: () => void): () => Effect.Effect<void>;

  listLabels(accountId: string): Effect.Effect<MailLabel[], Error>;
  currentMessageId?(accountId: string, messageId: string): string;
  getSummaries(accountId: string, messageIds: string[]): Effect.Effect<MessageSummary[], Error>;
  getMessage(
    accountId: string,
    messageId: string,
    opened?: Opened,
  ): Effect.Effect<MessageDetail, Error>;
  getThread?(accountId: string, threadId: string): Effect.Effect<MessageDetail[], Error>;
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
  sendDraft(
    accountId: string,
    draftId: string,
    mail: OutgoingMail,
    context?: SubmissionContext,
  ): Sent;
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
