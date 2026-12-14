import type { ReportTags } from "@otter/shared/error-reports";
import { AccountChanged } from "../account-copy.ts";
import { SignInCancelledError, SignInTimedOutError } from "../identity/google.ts";
import { logger } from "../logger.ts";
import { isSignInFailure } from "../connections/protocol-errors.ts";
import { SyncCancelled } from "../connections/requests.ts";
import { imapHostOf, isAccountId, providerKindOf } from "../connections/account-store.ts";
import { knownImapServer } from "../connections/imap-discovery.ts";

export function describeFailure(channel: string, params: unknown, err: unknown): { error: string } {
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof AccountChanged || err instanceof SignInTimedOutError || needsSignIn(err))
    logger.info("handlers", `${channel}: ${message}`);
  else if (!(err instanceof SignInCancelledError || err instanceof SyncCancelled))
    logger.failure("handlers", `${channel} failed`, err, reportTags(params));
  return { error: message };
}

/** A missing or refused IMAP password: the mailbox asks for it, and adding one says why. */
const needsSignIn = (err: unknown): boolean =>
  isSignInFailure(err) || (err instanceof Error && isSignInFailure(err.cause));

function reportTags(params: unknown): ReportTags | undefined {
  const accountId = (params as { accountId?: unknown } | null)?.accountId;
  if (typeof accountId !== "string" || !isAccountId(accountId)) return undefined;
  const provider = providerKindOf(accountId);
  if (provider !== "imap") return { provider };
  return { provider, server: knownImapServer(imapHostOf(accountId)) };
}
