import * as Effect from "effect/Effect";
import { GMAIL_CAPABILITIES } from "@otter/contracts";

import { SIGNED_OUT_MESSAGE } from "@otter/runtime/identity/google";
import { platform } from "@otter/runtime/platform";
import { mailRequest, type MailProvider } from "../provider.ts";

import { deleteDraft, findDraftIdByMessageId, getDraftVersion } from "./drafts.ts";

import { createLabel, deleteLabel, listLabels, updateLabel } from "./labels.ts";
import { listMessageIdsPage, searchMailPage } from "./listing.ts";
import {
  fetchAttachment,
  fetchMetadataForIds,
  fetchReplyHeaders,
  getMessage,
  getThread,
  getUnsubscribeHeaders,
} from "./messages.ts";
import { isCoolingDown } from "./quota.ts";
import { saveDraft, sendDraft, sendMessage, sendRawMessage } from "./send.ts";
import { getSendAs, getSignature, setSignature } from "./settings.ts";
import { backfillGmail, needsBackfill, syncGmail } from "./sync.ts";
import { renewWatch } from "./watch.ts";
import * as writes from "./writes.ts";

export const gmailProvider: MailProvider = {
  kind: "gmail",
  capabilities: GMAIL_CAPABILITIES,

  isSignedIn: (accountId) => platform().google.isSignedIn(accountId),
  signedOutMessage: SIGNED_OUT_MESSAGE,

  sync: mailRequest(syncGmail),
  needsBackfill: mailRequest(needsBackfill),
  backfill: mailRequest(backfillGmail),
  isCoolingDown,
  watchViaRelay: mailRequest(renewWatch),

  listLabels: mailRequest(listLabels),
  getSummaries: mailRequest(fetchMetadataForIds),
  getMessage: mailRequest(getMessage),
  getThread: mailRequest(getThread),
  webLink: (accountId, threadId) =>
    Effect.succeed(
      `https://mail.google.com/mail/u/${encodeURIComponent(accountId)}/#all/${threadId}`,
    ),
  fetchAttachment: mailRequest(fetchAttachment),
  getReplyHeaders: mailRequest(fetchReplyHeaders),
  getUnsubscribeHeaders: mailRequest(getUnsubscribeHeaders),
  listIds: mailRequest(listMessageIdsPage),
  search: mailRequest(searchMailPage),

  modifyMessage: mailRequest(writes.modifyMessage),
  modifyThread: mailRequest(writes.modifyThread),
  trashMessage: mailRequest(writes.trashMessage),
  trashThread: mailRequest(writes.trashThread),
  untrashMessage: mailRequest(writes.untrashMessage),
  untrashThread: mailRequest(writes.untrashThread),
  markRead: mailRequest(writes.batchMarkRead),
  deleteForever: mailRequest(writes.batchDeleteMessages),
  emptyFolder: mailRequest(writes.emptyFolder),

  createLabel: mailRequest(createLabel),
  updateLabel: mailRequest(updateLabel),
  deleteLabel: mailRequest(deleteLabel),

  send: sendMessage,
  sendDraft,
  sendRaw: sendRawMessage,
  saveDraft,
  deleteDraft,
  getDraftVersion: mailRequest(getDraftVersion),
  findDraftId: mailRequest(findDraftIdByMessageId),

  sendAs: mailRequest(getSendAs),
  signatures: { get: mailRequest(getSignature), set: setSignature },
};
