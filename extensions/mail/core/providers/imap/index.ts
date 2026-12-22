import * as Effect from "effect/Effect";
import { attempt } from "@otter/runtime/effects";
import { CurrentLane } from "@otter/runtime/connections/requests";
import { IMAP_CAPABILITIES } from "@otter/contracts";

import { mailboxSession } from "@otter/runtime/connections/session";
import { MailProtocolError } from "../../protocols/index.ts";
import { hasImapPassword } from "@otter/runtime/connections/imap-passwords";
import type { ErrorKind, MailProvider } from "../provider.ts";
import { closeImap, FolderChanged, failedServer, tier } from "./connection.ts";
import { forgetFolders } from "./folders.ts";
import * as reads from "./reads.ts";
import * as send from "./send.ts";
import { backfillDeliveredTo, needsDeliveredTo, readLabels, syncImap } from "./sync.ts";
import { watchInbox } from "./watch.ts";
import * as writes from "./writes.ts";

/** The web app's tunnel turned a connection away (mail-socket.ts): wait, like a rate limit. */
const tooManyConnections = (err: MailProtocolError) =>
  err.kind === "network" && /Too many connections/i.test(err.message);

function errorKind(err: unknown): ErrorKind | null {
  if (err instanceof reads.MessageGone) return "notFound";
  if (!(err instanceof MailProtocolError)) return null;
  if (err.kind === "auth") return "auth";
  if (tooManyConnections(err)) return "rateLimit";
  if (err.kind === "network" || err.kind === "timeout") return "network";
  // Too many connections, or the server is unwell: back off like a rate limit.
  const code = (err as { code?: string }).code;
  if (code === "LIMIT" || code === "UNAVAILABLE" || code === "INUSE") return "rateLimit";
  return null;
}

function describeError(err: unknown): string {
  if (err instanceof FolderChanged) return err.message;
  if (err instanceof MailProtocolError) {
    const where = failedServer.get(err);
    const host = where?.host ?? "the mail server";
    if (err.kind === "auth") return `Wrong password for ${where?.user ?? "this mailbox"}`;
    if (/certificate|self[- ]signed|CERT_|unable to verify/i.test(err.message)) {
      return `${host}'s certificate isn't trusted. Check the server name`;
    }
    if (tooManyConnections(err)) return "Too many connections, retrying shortly";
    if (err.kind === "network") return `Can't reach ${host}. Retrying`;
    if (err.kind === "timeout") return `${host} isn't answering. Retrying`;
    const text = (err as { serverText?: string }).serverText || err.message;
    return `${host}: ${text.slice(0, 200)}`;
  }
  const text = String(err);
  return text.length > 240 ? `${text.slice(0, 240)}…` : text;
}

export async function resetImapConnection(accountId: string) {
  const owner = mailboxSession(accountId);
  await closeImap(accountId);
  owner.assertActive();
  forgetFolders(accountId);
  reads.forgetMoves(accountId);
}

const inLane = (work: () => Promise<void>) =>
  Effect.flatMap(CurrentLane, (lane) =>
    Effect.uninterruptible(attempt(() => (lane ? tier().run(lane, work) : work()))),
  );

export const imapProvider = {
  kind: "imap",
  capabilities: IMAP_CAPABILITIES,

  isSignedIn: hasImapPassword,
  signedOutMessage: "Enter this mailbox's password to sync it.",
  removeAccount: (id) => inLane(() => resetImapConnection(id)),

  sync: (id, ctx) => inLane(() => syncImap(id, ctx)),
  needsBackfill: needsDeliveredTo,
  backfill: (id, ctx) => inLane(() => backfillDeliveredTo(id, ctx)),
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
