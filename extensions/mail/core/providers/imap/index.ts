import * as Effect from "effect/Effect";
import { evaluate } from "@otter/runtime/effects";
import { IMAP_CAPABILITIES } from "@otter/contracts";

import { mailboxSession } from "@otter/runtime/connections/session";

import { hasImapPassword } from "@otter/runtime/connections/imap-passwords";
import {
  mailRequest,
  type MailProvider,
  deliveryFailure,
  type SubmissionContext,
} from "../provider.ts";
import { closeImap } from "./connection.ts";
import { forgetFolders } from "./folders.ts";
import * as reads from "./reads.ts";
import * as send from "./send.ts";
import { backfillDeliveredTo, needsDeliveredTo, readLabels, syncImap } from "./sync.ts";
import { watchInbox } from "./watch.ts";
import * as writes from "./writes.ts";

export const resetImapConnection = Effect.fnUntraced(function* (accountId: string) {
  const owner = mailboxSession(accountId);
  yield* closeImap(accountId);
  yield* evaluate(owner.assertActive);
  forgetFolders(accountId);
  reads.forgetMoves(accountId);
});

export const imapProvider = {
  kind: "imap",
  capabilities: IMAP_CAPABILITIES,

  isSignedIn: hasImapPassword,
  signedOutMessage: "Enter this mailbox's password to sync it.",
  removeAccount: mailRequest(resetImapConnection),

  sync: mailRequest(syncImap),
  needsBackfill: mailRequest(needsDeliveredTo),
  backfill: mailRequest(backfillDeliveredTo),

  watch: watchInbox,

  listLabels: mailRequest(readLabels),
  currentMessageId: reads.currentId,
  getSummaries: mailRequest(reads.getSummaries),
  getMessage: mailRequest(reads.getMessage),
  fetchAttachment: mailRequest(reads.fetchAttachment),
  getReplyHeaders: mailRequest(reads.getReplyHeaders),
  getUnsubscribeHeaders: mailRequest(reads.getUnsubscribeHeaders),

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

  send: (accountId, mail) => send.send(accountId, mail).pipe(Effect.mapError(deliveryFailure)),
  sendDraft: (accountId, draftId, mail, context?: SubmissionContext) =>
    send.sendDraft(accountId, draftId, mail, context).pipe(Effect.mapError(deliveryFailure)),
  sendRaw: (accountId, raw) => send.sendRaw(accountId, raw).pipe(Effect.mapError(deliveryFailure)),

  saveDraft: send.saveDraft,
  deleteDraft: send.deleteDraft,
  getDraftVersion: mailRequest(send.getDraftVersion),
  findDraftId: mailRequest(send.findDraftId),
} satisfies MailProvider;
