import * as Effect from "effect/Effect";
import { evaluate } from "@otter/runtime/effects";
import { OUTLOOK_CAPABILITIES } from "@otter/contracts";

import { OUTLOOK_SIGNED_OUT_MESSAGE } from "@otter/runtime/identity/microsoft";
import { isSignedIn } from "@otter/runtime/connections/sign-in-state";
import { captureMailbox, sharedMailbox } from "@otter/runtime/connections/account-store";
import * as mailStore from "../../storage/mail-store.ts";
import type { MailProvider } from "../provider.ts";

import { forgetFolders, labelsOf, readMailbox } from "./folders.ts";
import { describeError, errorKind, isCoolingDown } from "@otter/runtime/connections/graph";
import * as messages from "./messages.ts";

import * as search from "./search.ts";
import * as send from "./send.ts";
import { backfillOutlook, forgetOutlookSync, needsBackfill, syncOutlook } from "./sync.ts";
import { endSubscription, renewSubscription } from "./watch.ts";
import * as writes from "./writes.ts";

export const outlookProvider: MailProvider = {
  kind: "outlook",
  capabilities: OUTLOOK_CAPABILITIES,

  isSignedIn,
  signedOutMessage: OUTLOOK_SIGNED_OUT_MESSAGE,
  removeAccount: Effect.fnUntraced(function* (accountId: string) {
    const owner = captureMailbox(accountId);
    if (!sharedMailbox(accountId)) yield* endSubscription(accountId);
    yield* evaluate(owner.assertActive);
    forgetOutlookSync(accountId);
    forgetFolders(accountId);
  }),

  sync: syncOutlook,
  needsBackfill,
  backfill: backfillOutlook,
  isCoolingDown,
  errorKind,
  describeError,

  watchViaRelay: (accountId) => renewSubscription(accountId),

  listLabels: (accountId) =>
    Effect.flatMap(readMailbox(accountId), (mailbox) => labelsOf(accountId, mailbox)),
  getSummaries: messages.getSummaries,
  getMessage: messages.getMessage,
  webLink: (accountId, _threadId, messageId) => messages.getWebLink(accountId, messageId),
  fetchAttachment: messages.fetchAttachment,
  getReplyHeaders: messages.getReplyHeaders,
  getUnsubscribeHeaders: messages.getUnsubscribeHeaders,
  listIds: search.listIds,
  search: (accountId, q, pageToken, maxResults) =>
    Effect.flatMap(mailStore.getLabels(accountId), (labels) =>
      search.search(accountId, q, pageToken, maxResults, labels),
    ),

  modifyMessage: writes.modifyMessage,
  modifyThread: writes.modifyThread,
  trashMessage: writes.trashMessage,
  trashThread: writes.trashThread,
  untrashMessage: writes.untrashMessage,
  untrashThread: writes.untrashThread,
  markRead: writes.markRead,
  deleteForever: writes.deleteForever,
  emptyFolder: writes.emptyFolder,

  createLabel: writes.createLabel,
  updateLabel: writes.updateLabel,
  deleteLabel: writes.deleteLabel,

  send: (accountId, mail, context) => send.send(accountId, mail, undefined, context),
  sendDraft: send.sendDraft,
  scheduleSend: send.scheduleSend,
  cancelScheduledSend: send.cancelScheduledSend,
  sendRaw: (accountId, raw) => send.sendRaw(accountId, raw),

  saveDraft: send.saveDraft,
  deleteDraft: send.deleteDraft,
  getDraftVersion: send.getDraftVersion,
  getDraftRevision: send.getDraftRevision,
  findDraftId: send.findDraftId,
};
