import type * as Scope from "effect/Scope";
import { ProviderSignedOut, SendUncertain, withCause } from "@otter/contracts/failures";
import { requestFailure } from "@otter/runtime/connections/provider-failure";
import { isMailProtocolError, protocolFailure } from "@otter/runtime/connections/protocol-errors";
import * as S from "effect/Schema";
import * as Predicate from "effect/Predicate";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { isSyncCancelled, type Opened } from "@otter/runtime/connections/requests";
export { SyncCancelled, type Opened } from "@otter/runtime/connections/requests";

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

export { SendUncertain };

export function mailFailure(error: Error) {
  if (isSyncCancelled(error) || Predicate.isTagged(error, "UserError")) return error;
  if (Predicate.isTagged(error, "NeedsPassword"))
    return new ProviderSignedOut({ message: error.message });
  if (isMailProtocolError(error)) {
    return withCause(protocolFailure(error), error);
  }
  return requestFailure(error);
}

export const deliveryFailure = (error: Error) =>
  S.is(SendUncertain)(error) ? error : mailFailure(error);
export const draftFailure = (error: Error) =>
  Predicate.isTagged(error, "DraftChanged") ? error : mailFailure(error);

export function mailRequest<Args extends unknown[], A>(
  run: (...args: Args) => Effect.Effect<A, Error>,
) {
  return (...args: Args) => run(...args).pipe(Effect.mapError(mailFailure));
}

type MailFailure = ReturnType<typeof mailFailure>;
type DeliveryFailure = ReturnType<typeof deliveryFailure>;
type DraftFailure = ReturnType<typeof draftFailure>;

export type ScheduleOutcome = "cancelled" | "sent";

export type SavedDraft = {
  draftId: string;
  messageId?: string;
  threadId?: string;
  revision?: string;
};

type Sent = Effect.Effect<{ messageId?: string }, DeliveryFailure>;

export interface MailProvider {
  readonly kind: MailProviderKind;
  readonly capabilities: MailCapabilities;

  isSignedIn(accountId: string): boolean;
  readonly signedOutMessage: string;
  removeAccount?(accountId: string): Effect.Effect<void, MailFailure>;

  sync(accountId: string, ctx: SyncContext): Effect.Effect<void, MailFailure>;
  needsBackfill?(accountId: string): Effect.Effect<boolean, MailFailure>;
  backfill?(accountId: string, ctx: SyncContext): Effect.Effect<void, MailFailure>;
  isCoolingDown?(accountId: string, now: number): boolean;

  watchViaRelay?(accountId: string, topic: string): Effect.Effect<boolean, MailFailure>;
  watch?(accountId: string, onChange: Effect.Effect<void>): Effect.Effect<void, Error, Scope.Scope>;

  listLabels(accountId: string): Effect.Effect<MailLabel[], MailFailure>;
  currentMessageId?(accountId: string, messageId: string): string;
  getSummaries(
    accountId: string,
    messageIds: string[],
  ): Effect.Effect<MessageSummary[], MailFailure>;
  getMessage(
    accountId: string,
    messageId: string,
    opened?: Opened,
  ): Effect.Effect<MessageDetail, MailFailure>;
  getThread?(accountId: string, threadId: string): Effect.Effect<MessageDetail[], MailFailure>;
  webLink?(
    accountId: string,
    threadId: string,
    messageId: string,
  ): Effect.Effect<string | null, MailFailure>;
  fetchAttachment(
    accountId: string,
    messageId: string,
    attachmentId: string,
  ): Effect.Effect<Uint8Array, MailFailure>;
  getReplyHeaders(accountId: string, messageId: string): Effect.Effect<ReplyHeaders, MailFailure>;
  getUnsubscribeHeaders(
    accountId: string,
    messageId: string,
  ): Effect.Effect<UnsubscribeHeaders, MailFailure>;
  listIds?(
    accountId: string,
    params: { labelIds?: string[]; pageToken?: string; maxResults?: number; spamTrash?: boolean },
  ): Effect.Effect<{ ids: string[]; nextPageToken?: string }, MailFailure>;
  search?(
    accountId: string,
    q: string,
    pageToken: string | undefined,
    maxResults: number,
  ): Effect.Effect<FoundMail, MailFailure>;

  modifyMessage(
    accountId: string,
    messageId: string,
    change: LabelChange,
  ): Effect.Effect<void, MailFailure>;
  modifyThread(
    accountId: string,
    threadId: string,
    change: LabelChange,
    from?: string,
  ): Effect.Effect<void, MailFailure>;
  trashMessage(accountId: string, messageId: string): Effect.Effect<void, MailFailure>;
  trashThread(accountId: string, threadId: string, from?: string): Effect.Effect<void, MailFailure>;
  untrashMessage(
    accountId: string,
    messageId: string,
  ): Effect.Effect<MessageSummary[], MailFailure>;
  untrashThread(accountId: string, threadId: string): Effect.Effect<MessageSummary[], MailFailure>;
  markRead(accountId: string, messageIds: string[]): Effect.Effect<void, MailFailure>;
  deleteForever(accountId: string, messageIds: string[]): Effect.Effect<void, MailFailure>;
  emptyFolder(
    accountId: string,
    labelId: "SPAM" | "TRASH",
    cachedIds: string[],
  ): Effect.Effect<string[], MailFailure>;

  createLabel(accountId: string, name: string): Effect.Effect<MailLabel, MailFailure>;
  updateLabel(accountId: string, edit: LabelEdit): Effect.Effect<void, MailFailure>;
  deleteLabel(accountId: string, labelId: string): Effect.Effect<void, MailFailure>;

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
  ): Effect.Effect<{ messageId: string }, DeliveryFailure>;
  cancelScheduledSend?(
    accountId: string,
    messageId: string,
  ): Effect.Effect<ScheduleOutcome, DeliveryFailure>;
  sendRaw(accountId: string, raw: string, threadId?: string): Effect.Effect<void, DeliveryFailure>;

  saveDraft(accountId: string, draft: DraftSave): Effect.Effect<SavedDraft, DraftFailure>;
  deleteDraft(
    accountId: string,
    draftId: string,
    expectRevision?: string,
  ): Effect.Effect<{ messageId?: string }, DraftFailure>;
  getDraftVersion(accountId: string, draftId: string): Effect.Effect<string | null, MailFailure>;
  getDraftRevision?(accountId: string, draftId: string): Effect.Effect<string | null, MailFailure>;
  findDraftId(accountId: string, messageId: string): Effect.Effect<string | null, MailFailure>;

  signatures?: {
    get(accountId: string, email: string): Effect.Effect<string, MailFailure>;
    set(
      accountId: string,
      email: string,
      html: string,
    ): Effect.Effect<string, MailFailure | SignatureNotAllowed>;
  };

  sendAs?(accountId: string, email: string): Effect.Effect<string[], MailFailure>;
}
