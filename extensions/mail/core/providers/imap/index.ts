import { protocolFailure } from "../../protocols/common.ts";
import * as Effect from "effect/Effect";
import { evaluate } from "@otter/runtime/effects";
import { IMAP_CAPABILITIES } from "@otter/contracts";

import { mailboxSession } from "@otter/runtime/connections/session";
import { ImapError, MailProtocolError } from "../../protocols/index.ts";
import { hasImapPassword } from "@otter/runtime/connections/imap-passwords";
import type { ErrorKind, MailProvider } from "../provider.ts";
import { closeImap, FolderChanged, failedServer } from "./connection.ts";
import { forgetFolders } from "./folders.ts";
import * as reads from "./reads.ts";
import * as send from "./send.ts";
import { backfillDeliveredTo, needsDeliveredTo, readLabels, syncImap } from "./sync.ts";
import { watchInbox } from "./watch.ts";
import * as writes from "./writes.ts";

const reasonOf = (error: MailProtocolError) =>
  error instanceof ImapError ? error.reason : protocolFailure(error);
function errorKind(err: unknown): ErrorKind | null {
  if (err instanceof reads.MessageGone) return "notFound";
  if (!(err instanceof MailProtocolError)) return null;
  switch (reasonOf(err)._tag) {
    case "ProviderSignedOut":
      return "auth";
    case "ProviderRateLimited":
      return "rateLimit";
    case "ProviderOffline":
    case "ProviderTimedOut":
      return "network";
    default:
      return null;
  }
}

function describeError(err: unknown): string {
  if (err instanceof FolderChanged) return err.message;
  if (err instanceof MailProtocolError) {
    const where = failedServer.get(err);
    const host = where?.host ?? "the mail server";
    const reason = reasonOf(err);
    if (reason._tag === "ProviderSignedOut")
      return `Wrong password for ${where?.user ?? "this mailbox"}`;
    if (/certificate|self[- ]signed|CERT_|unable to verify/i.test(err.message)) {
      return `${host}'s certificate isn't trusted. Check the server name`;
    }
    if (err.kind === "network" && reason._tag === "ProviderRateLimited")
      return "Too many connections, retrying shortly";
    if (reason._tag === "ProviderOffline") return `Can't reach ${host}. Retrying`;
    if (reason._tag === "ProviderTimedOut") return `${host} isn't answering. Retrying`;
    const text = (err as { serverText?: string }).serverText || err.message;
    return `${host}: ${text.slice(0, 200)}`;
  }
  const text = String(err);
  return text.length > 240 ? `${text.slice(0, 240)}…` : text;
}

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
  removeAccount: resetImapConnection,

  sync: syncImap,
  needsBackfill: needsDeliveredTo,
  backfill: backfillDeliveredTo,
  errorKind,
  describeError,

  watch: watchInbox,

  listLabels: readLabels,
  currentMessageId: reads.currentId,
  getSummaries: reads.getSummaries,
  getMessage: reads.getMessage,
  fetchAttachment: reads.fetchAttachment,
  getReplyHeaders: reads.getReplyHeaders,
  getUnsubscribeHeaders: reads.getUnsubscribeHeaders,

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

  send: send.send,
  sendDraft: send.sendDraft,
  sendRaw: (accountId, raw) => send.sendRaw(accountId, raw),

  saveDraft: send.saveDraft,
  deleteDraft: send.deleteDraft,
  getDraftVersion: send.getDraftVersion,
  findDraftId: send.findDraftId,
} satisfies MailProvider;
