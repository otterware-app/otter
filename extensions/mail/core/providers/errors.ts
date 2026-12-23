import { isProviderFailure } from "@otter/contracts/failures";
import { OUTLOOK_SIGNED_OUT_MESSAGE } from "@otter/runtime/identity/microsoft";
import { isMailProtocolError, protocolFailure } from "@otter/runtime/connections/protocol-errors";
import * as Predicate from "effect/Predicate";
import { failedServer } from "./imap/connection.ts";
import { gmailMessage } from "./gmail/errors.ts";
import type { MailProvider } from "./provider.ts";

export function mailMessage(provider: MailProvider["kind"], error: unknown): string {
  if (Predicate.isTagged(error, "OperationFailed") && error instanceof Error && error.cause)
    error = error.cause;
  if (provider === "imap") return imapMessage(error);
  if (provider === "gmail") return gmailMessage(error);
  if (!isProviderFailure(error)) return String(error).slice(0, 240);
  const { status, message } = error;
  if (error._tag === "ProviderRateLimited" && status === 429)
    return "Outlook is limiting requests right now. Retrying shortly";
  if (status === 403)
    return "Outlook refused access to this mailbox. Sign in to it again to allow Otter";
  if (error._tag === "ProviderSignedOut") return OUTLOOK_SIGNED_OUT_MESSAGE;
  if (status && status >= 500) return "Outlook is having trouble right now. Retrying shortly";
  if (error._tag === "ProviderOffline" || error._tag === "ProviderTimedOut")
    return "Can't reach Outlook. Retrying when the connection is back";
  return message.replace(/^Microsoft Graph error: /, "Outlook error ").slice(0, 240);
}

function imapMessage(err: unknown): string {
  if (isProviderFailure(err) && isMailProtocolError(err.cause)) err = err.cause;
  if (Predicate.isTagged(err, "FolderChanged") && err instanceof Error) return err.message;
  if (isMailProtocolError(err)) {
    const where = failedServer.get(err);
    const host = where?.host ?? "the mail server";
    const reason = protocolFailure(err);
    if (reason._tag === "ProviderSignedOut")
      return `Wrong password for ${where?.user ?? "this mailbox"}`;
    if (/certificate|self[- ]signed|CERT_|unable to verify/i.test(err.message)) {
      return `${host}'s certificate isn't trusted. Check the server name`;
    }
    if (err.kind === "network" && reason._tag === "ProviderRateLimited")
      return "Too many connections, retrying shortly";
    if (reason._tag === "ProviderOffline") return `Can't reach ${host}. Retrying`;
    if (reason._tag === "ProviderTimedOut") return `${host} isn't answering. Retrying`;
    const text =
      ("serverText" in err && typeof err.serverText === "string" && err.serverText) || err.message;
    return `${host}: ${text.slice(0, 200)}`;
  }
  const text = String(err);
  return text.length > 240 ? `${text.slice(0, 240)}…` : text;
}
