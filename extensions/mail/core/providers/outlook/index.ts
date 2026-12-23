import * as Effect from "effect/Effect";
import { evaluate } from "@otter/runtime/effects";
import { OUTLOOK_CAPABILITIES } from "@otter/contracts";

import { OUTLOOK_SIGNED_OUT_MESSAGE } from "@otter/runtime/identity/microsoft";
import { isSignedIn } from "@otter/runtime/connections/sign-in-state";
import { captureMailbox, sharedMailbox } from "@otter/runtime/connections/account-store";
import * as mailStore from "../../storage/mail-store.ts";
import { mailRequest, type MailProvider, mailFailure } from "../provider.ts";

import { forgetFolders, labelsOf, readMailbox } from "./folders.ts";
import { isCoolingDown } from "@otter/runtime/connections/graph";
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
  }, Effect.mapError(mailFailure)),

  sync: mailRequest(syncOutlook),
  needsBackfill: mailRequest(needsBackfill),
  backfill: mailRequest(backfillOutlook),
  isCoolingDown,

  watchViaRelay: (accountId) => renewSubscription(accountId).pipe(Effect.mapError(mailFailure)),

  listLabels: (accountId) =>
    Effect.flatMap(readMailbox(accountId), (mailbox) => labelsOf(accountId, mailbox)).pipe(
      Effect.mapError(mailFailure),
    ),
  getSummaries: mailRequest(messages.getSummaries),
  getMessage: mailRequest(messages.getMessage),
  webLink: (accountId, _threadId, messageId) =>
    messages.getWebLink(accountId, messageId).pipe(Effect.mapError(mailFailure)),
  fetchAttachment: mailRequest(messages.fetchAttachment),
  getReplyHeaders: mailRequest(messages.getReplyHeaders),
  getUnsubscribeHeaders: mailRequest(messages.getUnsubscribeHeaders),
  listIds: mailRequest(search.listIds),
  search: (accountId, q, pageToken, maxResults) =>
    Effect.flatMap(mailStore.getLabels(accountId), (labels) =>
      search.search(accountId, q, pageToken, maxResults, labels),
    ).pipe(Effect.mapError(mailFailure)),

  modifyMessage: mailRequest(writes.modifyMessage),
  modifyThread: mailRequest(writes.modifyThread),
  trashMessage: mailRequest(writes.trashMessage),
  trashThread: mailRequest(writes.trashThread),
  untrashMessage: mailRequest(writes.untrashMessage),
  untrashThread: mailRequest(writes.untrashThread),
  markRead: mailRequest(writes.markRead),
  deleteForever: mailRequest(writes.deleteForever),
  emptyFolder: mailRequest(writes.emptyFolder),

  createLabel: mailRequest(writes.createLabel),
  updateLabel: mailRequest(writes.updateLabel),
  deleteLabel: mailRequest(writes.deleteLabel),

  send: (accountId, mail, context) => send.send(accountId, mail, undefined, context),
  sendDraft: send.sendDraft,
  scheduleSend: send.scheduleSend,
  cancelScheduledSend: send.cancelScheduledSend,
  sendRaw: (accountId, raw) => send.sendRaw(accountId, raw),

  saveDraft: send.saveDraft,
  deleteDraft: send.deleteDraft,
  getDraftVersion: mailRequest(send.getDraftVersion),
  getDraftRevision: mailRequest(send.getDraftRevision),
  findDraftId: mailRequest(send.findDraftId),
};
