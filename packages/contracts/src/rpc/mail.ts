import * as S from "effect/Schema";
import { Rpc, RpcGroup } from "effect/rpc";
import { array } from "./schema.ts";
import { RequestFailure, DeliveryFailure } from "../failures.ts";

const mailServer = S.Struct({
  host: S.String,
  port: S.Finite,
  security: S.Literals(["tls", "starttls"]),
});
const imapSettings = S.Struct({ username: S.String, imap: mailServer, smtp: mailServer });
const mailCapabilities = S.Struct({
  sharing: S.optional(S.Literals(["folders", "mailboxes"])),
  categories: S.Boolean,
  multipleLabels: S.Boolean,
  foldersAndCategories: S.optional(S.Boolean),
  archiveFolder: S.optional(S.Boolean),
  stars: S.optional(S.Boolean),
  labelColors: S.Boolean,
  serverSignatures: S.Boolean,
  calendar: S.Boolean,
  relayPush: S.Boolean,
  serverScheduledSend: S.optional(S.Boolean),
  sendAs: S.optional(S.Literals(["server", "device"])),
});
const aliasMailbox = S.Struct({
  address: S.String,
  name: S.optional(S.String),
  color: S.optional(S.String),
  signature: S.optional(S.String),
});
const resourceKind = S.Literals(["mail", "calendar"]);
export const mailAccount = S.Struct({
  id: S.String,
  email: S.String,
  name: S.String,
  provider: S.optional(S.Literals(["gmail", "imap", "outlook"])),
  imap: S.optional(imapSettings),
  sharedMail: S.optional(S.Literals(["address", "directory"])),
  sharedVia: S.optional(S.String),
  graphUserId: S.optional(S.String),
  sharedFolders: S.optional(array(S.String)),
  capabilities: S.optional(mailCapabilities),
  picture: S.optional(S.String),
  displayName: S.optional(S.String),
  color: S.optional(S.String),
  customPicture: S.optional(S.String),
  signature: S.optional(S.String),
  signatureInGmail: S.optional(S.Boolean),
  sendAs: S.optional(array(S.String)),
  aliasMailboxes: S.optional(array(aliasMailbox)),
  aliasPictures: S.optional(S.Record(S.String, S.String)),
  signedOut: S.optional(S.Boolean),
  services: S.optional(array(resourceKind)),
});
const accountRef = S.Struct({ accountId: S.String });
const addImapAccountParams = S.Struct({
  email: S.String,
  name: S.optional(S.String),
  password: S.String,
  imap: imapSettings,
});
const updateAccountParams = S.Struct({
  accountId: S.String,
  displayName: S.optional(S.String),
  color: S.optional(S.String),
  customPicture: S.optional(S.String),
  aliasPicture: S.optional(S.Struct({ address: S.String, picture: S.String })),
  signature: S.optional(S.String),
  sendAs: S.optional(array(S.String)),
  aliasMailboxes: S.optional(array(aliasMailbox)),
});
const mailLabel = S.Struct({
  id: S.String,
  name: S.String,
  type: S.Literals(["user", "system"]),
  unread: S.optional(S.Finite),
  total: S.optional(S.Finite),
  color: S.optional(S.Struct({ backgroundColor: S.String, textColor: S.String })),
});
const listMessagesParams = S.Struct({
  accountId: S.String,
  labelIds: S.optional(array(S.String)),
  alias: S.optional(S.String),
  pageToken: S.optional(S.String),
  maxResults: S.optional(S.Finite),
});
const messageSummary = S.Struct({
  id: S.String,
  accountId: S.optional(S.String),
  threadId: S.String,
  fromName: S.String,
  fromEmail: S.String,
  to: S.String,
  cc: S.optional(S.String),
  subject: S.String,
  snippet: S.String,
  date: S.Finite,
  unread: S.Boolean,
  starred: S.Boolean,
  labelIds: array(S.String),
  hasAttachments: S.Boolean,
  draftInThread: S.optional(S.Boolean),
  threadCount: S.optional(S.Finite),
  threadUnread: S.optional(S.Boolean),
  threadStarred: S.optional(S.Boolean),
  threadLabelIds: S.optional(array(S.String)),
  threadSenders: S.optional(array(S.Struct({ name: S.String, email: S.String }))),
  messageIdHeader: S.optional(S.String),
  referencesHeader: S.optional(S.String),
  deliveredTo: S.optional(array(S.String)),
  draftRevision: S.optional(S.String),
});
const listMessagesResult = S.Struct({
  messages: array(messageSummary),
  nextPageToken: S.optional(S.String),
});
const combinedRule = S.Struct({
  accountId: S.String,
  allOf: array(S.String),
  noneOf: array(S.String),
  alias: S.optional(S.String),
});
const listCombinedMessagesParams = S.Struct({
  rules: array(combinedRule),
  pageToken: S.optional(S.String),
  maxResults: S.optional(S.Finite),
});
const mailSearchResult = S.Struct({
  messages: array(messageSummary),
  cursors: S.optional(S.Record(S.String, S.NullOr(S.String))),
  estimate: S.Finite,
  offline: S.optional(S.Boolean),
  failed: S.optional(array(S.String)),
});
const searchMessagesParams = S.Struct({
  q: S.String,
  accountId: S.optional(S.String),
  labelId: S.optional(S.String),
  rules: S.optional(array(combinedRule)),
  unread: S.optional(S.Boolean),
  starred: S.optional(S.Boolean),
  important: S.optional(S.Boolean),
  hasAttachments: S.optional(S.Boolean),
  withinDays: S.optional(S.Finite),
  pageToken: S.optional(S.String),
  maxResults: S.optional(S.Finite),
});
const messageDetail = S.Struct({
  ...messageSummary.fields,
  bodyHtml: S.NullOr(S.String),
  bodyText: S.NullOr(S.String),
  bcc: S.optional(S.String),
  replyTo: S.optional(S.String),
  attachments: array(
    S.Struct({
      id: S.String,
      filename: S.String,
      contentId: S.optional(S.String),
      mimeType: S.String,
      size: S.Finite,
    }),
  ),
});
const messageRef = S.Struct({ accountId: S.String, messageId: S.String });
const modifyMessageParams = S.Struct({
  accountId: S.String,
  messageId: S.String,
  addLabelIds: S.optional(array(S.String)),
  removeLabelIds: S.optional(array(S.String)),
});
const labelWrite = S.Struct({ ok: S.Literal(true), pending: S.optional(S.Boolean) });
const modifyThreadParams = S.Struct({
  accountId: S.String,
  threadId: S.String,
  addLabelIds: S.optional(array(S.String)),
  removeLabelIds: S.optional(array(S.String)),
  from: S.optional(S.String),
});
const threadRef = S.Struct({ accountId: S.String, threadId: S.String });
const mailSchedule = S.Struct({
  id: S.String,
  accountId: S.String,
  kind: S.Literals(["send", "snooze"]),
  dueAt: S.Finite,
  state: S.Literals(["failed", "pending", "running"]),
  subject: S.String,
  threadId: S.NullOr(S.String),
  error: S.NullOr(S.String),
  onServer: S.Boolean,
});
const composeAttachment = S.Struct({
  key: S.optional(S.String),
  name: S.String,
  mimeType: S.String,
  size: S.Finite,
  base64: S.String,
});
const composition = {
  from: S.optional(S.String),
  to: S.String,
  cc: S.optional(S.String),
  bcc: S.optional(S.String),
  subject: S.String,
  body: S.String,
  bodyHtml: S.optional(S.String),
  threadId: S.optional(S.String),
};
const sendMessageParams = S.Struct({
  owner: S.optional(S.NullOr(S.String)),
  principal: S.optional(S.String),
  scheduledAt: S.optional(S.Finite),
  accountId: S.String,
  ...composition,
  replyToMessageId: S.optional(S.String),
  attachments: S.optional(array(composeAttachment)),
  sessionKey: S.optional(S.String),
  draftId: S.optional(S.String),
  expectRevision: S.optional(S.String),
});
const sendResult = S.Union([
  S.Struct({ status: S.Literal("sent"), messageId: S.optional(S.String) }),
  S.Struct({ status: S.Literal("scheduled") }),
  S.Struct({ status: S.Literal("pending") }),
  S.Struct({ status: S.Literal("uncertain") }),
]);
const saveDraftParams = S.Struct({
  owner: S.optional(S.NullOr(S.String)),
  principal: S.optional(S.String),
  accountId: S.String,
  draftId: S.optional(S.String),
  sessionKey: S.optional(S.String),
  expectMessageId: S.optional(S.String),
  expectRevision: S.optional(S.String),
  ...composition,
  attachments: S.optional(array(composeAttachment)),
});
const saveDraftResult = S.Union([
  S.Struct({
    conflict: S.Literal(true),
    draftId: S.String,
    messageId: S.String,
    revision: S.optional(S.String),
  }),
  S.Struct({ gone: S.Literal(true), draftId: S.String }),
  S.Struct({
    draftId: S.String,
    messageId: S.optional(S.String),
    threadId: S.optional(S.String),
    revision: S.optional(S.String),
  }),
]);
const deleteDraftParams = S.Union([
  S.Struct({
    owner: S.optional(S.NullOr(S.String)),
    principal: S.optional(S.String),
    accountId: S.String,
    expectRevision: S.optional(S.String),
    draftId: S.String,
    sessionKey: S.optional(S.String),
  }),
  S.Struct({
    owner: S.optional(S.NullOr(S.String)),
    principal: S.optional(S.String),
    accountId: S.String,
    expectRevision: S.optional(S.String),
    sessionKey: S.String,
    draftId: S.optional(S.String),
  }),
]);
const getAttachmentParams = S.Struct({
  accountId: S.String,
  messageId: S.String,
  attachmentId: S.String,
  filename: S.String,
  mimeType: S.String,
});
const getAttachmentDataParams = S.Struct({
  accountId: S.String,
  messageId: S.String,
  attachmentId: S.String,
});
const attachmentFileParams = S.Struct({
  accountId: S.String,
  messageId: S.String,
  attachmentId: S.String,
  filename: S.String,
});
const pickAttachmentsResult = S.Struct({
  attachments: array(composeAttachment),
  error: S.optional(S.String),
});
const contactSuggestion = S.Struct({ name: S.String, email: S.String });
const syncStatus = S.Struct({
  accountId: S.String,
  syncing: S.Boolean,
  phase: S.Literals(["labels", "idle", "full", "incremental"]),
  synced: S.Finite,
  total: S.NullOr(S.Finite),
  lastSyncAt: S.NullOr(S.Finite),
  fullSyncDone: S.Boolean,
  error: S.NullOr(S.String),
  signInNeeded: S.Boolean,
  download: S.NullOr(S.Struct({ done: S.Finite, total: S.Finite })),
  revision: S.Finite,
});
const senderAvatarResult = S.Struct({ dataUrl: S.NullOr(S.String), isLogo: S.optional(S.Boolean) });

export const Mail = RpcGroup.make(
  Rpc.make("gmail:listAccounts", { success: array(mailAccount), error: RequestFailure }),
  Rpc.make("gmail:listSharedFolders", {
    payload: accountRef,
    success: array(S.Struct({ path: S.String, included: S.Boolean })),
    error: RequestFailure,
  }),
  Rpc.make("gmail:setSharedFolder", {
    payload: S.Struct({ accountId: S.String, path: S.String, enabled: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("gmail:listSharedMailboxes", {
    payload: S.Struct({ accountId: S.String, pageToken: S.optional(S.String) }),
    success: S.Struct({
      mailboxes: array(S.Struct({ email: S.String, name: S.String, userId: S.String })),
      pageToken: S.optional(S.String),
    }),
    error: RequestFailure,
  }),
  Rpc.make("gmail:addSharedMailbox", {
    payload: S.Struct({ accountId: S.String, email: S.String, userId: S.optional(S.String) }),
    success: mailAccount,
    error: RequestFailure,
  }),
  Rpc.make("gmail:addAccount", {
    payload: S.UndefinedOr(
      S.Struct({ email: S.optional(S.String), services: S.optional(array(resourceKind)) }),
    ),
    success: S.NullOr(mailAccount),
    error: RequestFailure,
  }),
  Rpc.make("gmail:refreshSignatures", { error: RequestFailure }),
  Rpc.make("gmail:cancelAddAccount", { error: RequestFailure }),
  Rpc.make("gmail:addOutlookAccount", {
    payload: S.UndefinedOr(
      S.Struct({ email: S.optional(S.String), services: S.optional(array(resourceKind)) }),
    ),
    success: S.NullOr(mailAccount),
    error: RequestFailure,
  }),
  Rpc.make("gmail:mailProviders", {
    success: S.Struct({ outlook: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("gmail:discoverImap", {
    payload: S.Struct({ email: S.String }),
    success: S.NullOr(imapSettings),
    error: RequestFailure,
  }),
  Rpc.make("gmail:addImapAccount", {
    payload: addImapAccountParams,
    success: mailAccount,
    error: RequestFailure,
  }),
  Rpc.make("gmail:signInImap", {
    payload: S.Struct({ accountId: S.String, password: S.String }),
    error: RequestFailure,
  }),
  Rpc.make("gmail:removeAccount", {
    payload: accountRef,
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("gmail:updateAccount", {
    payload: updateAccountParams,
    success: mailAccount,
    error: RequestFailure,
  }),
  Rpc.make("gmail:suggestSendAs", {
    payload: accountRef,
    success: array(S.String),
    error: RequestFailure,
  }),
  Rpc.make("gmail:listLabels", {
    payload: S.Struct({ accountId: S.String, alias: S.optional(S.String) }),
    success: array(mailLabel),
    error: RequestFailure,
  }),
  Rpc.make("gmail:createLabel", {
    payload: S.Struct({ accountId: S.String, name: S.String }),
    success: mailLabel,
    error: RequestFailure,
  }),
  Rpc.make("gmail:updateLabel", {
    payload: S.Struct({
      accountId: S.String,
      labelId: S.String,
      name: S.optional(S.String),
      color: S.optional(S.Struct({ backgroundColor: S.String, textColor: S.String })),
    }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("gmail:deleteLabel", {
    payload: S.Struct({ accountId: S.String, labelId: S.String }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("gmail:listMessages", {
    payload: listMessagesParams,
    success: listMessagesResult,
    error: RequestFailure,
  }),
  Rpc.make("gmail:listCombinedMessages", {
    payload: listCombinedMessagesParams,
    success: listMessagesResult,
    error: RequestFailure,
  }),
  Rpc.make("gmail:search", {
    payload: S.Struct({
      q: S.String,
      accountIds: array(S.String),
      cursors: S.optional(S.Record(S.String, S.NullOr(S.String))),
      localOnly: S.optional(S.Boolean),
    }),
    success: mailSearchResult,
    error: RequestFailure,
  }),
  Rpc.make("gmail:searchMessages", {
    payload: searchMessagesParams,
    success: listMessagesResult,
    error: RequestFailure,
  }),
  Rpc.make("gmail:countCombinedMessages", {
    payload: S.Struct({ rules: array(combinedRule) }),
    success: S.Struct({ total: S.Finite, unread: S.Finite }),
    error: RequestFailure,
  }),
  Rpc.make("gmail:getCachedMessages", {
    payload: S.Struct({
      items: array(
        S.Struct({ accountId: S.String, messageId: S.String, threadId: S.optional(S.String) }),
      ),
      alias: S.optional(S.String),
    }),
    success: S.Struct({
      messages: array(
        S.Struct({ accountId: S.String, messageId: S.String, detail: messageDetail }),
      ),
      threads: array(
        S.Struct({ accountId: S.String, threadId: S.String, messages: array(messageSummary) }),
      ),
    }),
    error: RequestFailure,
  }),
  Rpc.make("gmail:getCachedLabelIds", {
    payload: messageRef,
    success: S.NullOr(array(S.String)),
    error: RequestFailure,
  }),
  Rpc.make("gmail:getMessage", {
    payload: S.Struct({
      accountId: S.String,
      messageId: S.String,
      prefetch: S.optional(S.Boolean),
    }),
    success: S.NullOr(messageDetail),
    error: RequestFailure,
  }),
  Rpc.make("gmail:getWebLink", {
    payload: S.Struct({ accountId: S.String, threadId: S.String, messageId: S.String }),
    success: S.NullOr(S.String),
    error: RequestFailure,
  }),
  Rpc.make("gmail:modifyMessage", {
    payload: modifyMessageParams,
    success: labelWrite,
    error: RequestFailure,
  }),
  Rpc.make("gmail:trashMessage", {
    payload: messageRef,
    success: labelWrite,
    error: RequestFailure,
  }),
  Rpc.make("gmail:getThread", {
    payload: S.Struct({
      accountId: S.String,
      threadId: S.String,
      hydrate: S.optional(S.Boolean),
      fullThread: S.optional(S.Boolean),
      messageId: S.optional(S.String),
      alias: S.optional(S.String),
    }),
    success: array(messageSummary),
    error: RequestFailure,
  }),
  Rpc.make("gmail:modifyThread", {
    payload: modifyThreadParams,
    success: labelWrite,
    error: RequestFailure,
  }),
  Rpc.make("gmail:trashThread", {
    payload: S.Struct({ accountId: S.String, threadId: S.String, from: S.optional(S.String) }),
    success: labelWrite,
    error: RequestFailure,
  }),
  Rpc.make("gmail:discardThreadDrafts", {
    payload: messageRef,
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("gmail:untrashThread", {
    payload: threadRef,
    success: labelWrite,
    error: RequestFailure,
  }),
  Rpc.make("gmail:untrashMessage", {
    payload: messageRef,
    success: labelWrite,
    error: RequestFailure,
  }),
  Rpc.make("gmail:deleteThreadsForever", {
    payload: S.Struct({ accountId: S.String, threadIds: array(S.String) }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("gmail:markLabelRead", {
    payload: S.Struct({ accountId: S.String, labelId: S.String }),
    success: S.Struct({ count: S.Finite }),
    error: RequestFailure,
  }),
  Rpc.make("gmail:emptyFolder", {
    payload: S.Struct({ accountId: S.String, labelId: S.Literals(["SPAM", "TRASH"]) }),
    success: S.Struct({ deleted: S.Finite }),
    error: RequestFailure,
  }),
  Rpc.make("gmail:getUnsubscribe", {
    payload: S.Struct({ accountId: S.String, messageId: S.String, fromEmail: S.String }),
    success: S.NullOr(
      S.Struct({
        method: S.Literals(["web", "oneClick", "mailto"]),
        target: S.String,
        unsubscribed: S.Boolean,
      }),
    ),
    error: RequestFailure,
  }),
  Rpc.make("gmail:unsubscribe", {
    payload: messageRef,
    success: S.Union([S.Struct({ done: S.Literal(true) }), S.Struct({ openUrl: S.String })]),
    error: RequestFailure,
  }),
  Rpc.make("gmail:listSchedules", { success: array(mailSchedule), error: RequestFailure }),
  Rpc.make("gmail:cancelSchedule", {
    payload: S.Struct({ id: S.String }),
    success: S.UndefinedOr(S.Literals(["cancelled", "sent"])),
    error: DeliveryFailure,
  }),
  Rpc.make("gmail:snoozeThread", {
    payload: S.Struct({ accountId: S.String, threadId: S.String, dueAt: S.Finite }),
    error: RequestFailure,
  }),
  Rpc.make("gmail:sendMessage", {
    payload: sendMessageParams,
    success: sendResult,
    error: DeliveryFailure,
  }),
  Rpc.make("gmail:scheduleMessage", {
    payload: S.Struct({ ...sendMessageParams.fields, scheduledAt: S.Finite }),
    success: sendResult,
    error: DeliveryFailure,
  }),
  Rpc.make("gmail:saveDraft", {
    payload: saveDraftParams,
    success: saveDraftResult,
    error: RequestFailure,
  }).annotate(Rpc.ParseOptions, { onExcessProperty: "error" }),
  Rpc.make("gmail:getDraftForSession", {
    payload: S.Struct({ accountId: S.String, sessionKey: S.String }),
    success: S.NullOr(S.Struct({ draftId: S.String, messageId: S.String })),
    error: RequestFailure,
  }),
  Rpc.make("gmail:getDraftVersion", {
    payload: S.Struct({ accountId: S.String, draftId: S.String }),
    success: S.Struct({ messageId: S.NullOr(S.String), revision: S.optional(S.NullOr(S.String)) }),
    error: RequestFailure,
  }),
  Rpc.make("gmail:loadDraftVersion", {
    payload: S.Struct({ accountId: S.String, draftId: S.String, messageId: S.String }),
    success: messageDetail,
    error: RequestFailure,
  }),
  Rpc.make("gmail:deleteDraft", {
    payload: deleteDraftParams,
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("gmail:getDraftForMessage", {
    payload: messageRef,
    success: S.Struct({ draftId: S.NullOr(S.String), gone: S.optional(S.Literal(true)) }),
    error: RequestFailure,
  }),
  Rpc.make("gmail:getAttachment", {
    payload: getAttachmentParams,
    success: S.Struct({ saved: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("gmail:getAttachmentData", {
    payload: getAttachmentDataParams,
    success: S.Struct({ base64: S.String, size: S.Finite }),
    error: RequestFailure,
  }),
  Rpc.make("gmail:openComposeAttachment", {
    payload: S.Struct({ name: S.String, base64: S.String }),
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("gmail:proxyImage", {
    payload: S.Struct({ url: S.String }),
    success: S.Struct({ dataUrl: S.NullOr(S.String) }),
    error: RequestFailure,
  }),
  Rpc.make("gmail:openAttachment", {
    payload: attachmentFileParams,
    success: S.Struct({ ok: S.Boolean }),
    error: RequestFailure,
  }),
  Rpc.make("gmail:pickAttachments", {
    payload: S.Struct({ existingBytes: S.Finite }),
    success: pickAttachmentsResult,
    error: RequestFailure,
  }),
  Rpc.make("gmail:suggestContacts", {
    payload: S.Struct({ q: S.String, limit: S.optional(S.Finite) }),
    success: array(contactSuggestion),
    error: RequestFailure,
  }),
  Rpc.make("gmail:syncAccount", {
    payload: accountRef,
    success: syncStatus,
    error: RequestFailure,
  }),
  Rpc.make("gmail:getSyncStatus", {
    payload: accountRef,
    success: syncStatus,
    error: RequestFailure,
  }),
  Rpc.make("gmail:getSenderAvatar", {
    payload: S.Struct({ accountId: S.String, email: S.String }),
    success: senderAvatarResult,
    error: RequestFailure,
  }),
);
