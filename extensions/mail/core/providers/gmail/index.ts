import * as Effect from "effect/Effect";
import { GMAIL_CAPABILITIES } from "@otter/contracts";

import { SIGNED_OUT_MESSAGE } from "@otter/runtime/identity/google";
import { platform } from "@otter/runtime/platform";
import type { MailProvider } from "../provider.ts";

import { deleteDraft, findDraftIdByMessageId, getDraftVersion } from "./drafts.ts";
import { describeError, errorKind } from "./errors.ts";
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
import { inTier, isCoolingDown } from "./quota.ts";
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

  sync: syncGmail,
  needsBackfill,
  backfill: backfillGmail,
  background: inTier,
  isCoolingDown,
  errorKind,
  describeError,
  watchViaRelay: renewWatch,

  listLabels,
  getSummaries: fetchMetadataForIds,
  getMessage,
  getThread,
  webLink: (accountId, threadId) =>
    Effect.succeed(
      `https://mail.google.com/mail/u/${encodeURIComponent(accountId)}/#all/${threadId}`,
    ),
  fetchAttachment,
  getReplyHeaders: fetchReplyHeaders,
  getUnsubscribeHeaders,
  listIds: listMessageIdsPage,
  search: searchMailPage,

  modifyMessage: writes.modifyMessage,
  modifyThread: writes.modifyThread,
  trashMessage: writes.trashMessage,
  trashThread: writes.trashThread,
  untrashMessage: writes.untrashMessage,
  untrashThread: writes.untrashThread,
  markRead: writes.batchMarkRead,
  deleteForever: writes.batchDeleteMessages,
  emptyFolder: writes.emptyFolder,

  createLabel,
  updateLabel,
  deleteLabel,

  send: sendMessage,
  sendDraft,
  sendRaw: sendRawMessage,
  saveDraft,
  deleteDraft,
  getDraftVersion,
  findDraftId: findDraftIdByMessageId,

  sendAs: getSendAs,
  signatures: { get: getSignature, set: setSignature },
};
