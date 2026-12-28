import {
  operationFailure as classify,
  isBackendFailure,
  ProviderSignedOut,
  type BackendFailure,
} from "@otter/contracts/failures";
import type { ReportTags } from "@otter/shared/error-reports";
import { logger } from "../logger.ts";
import { isMailProtocolError, protocolFailure } from "../connections/protocol-errors.ts";
import * as Predicate from "effect/Predicate";
import { imapHostOf, isAccountId, providerKindOf } from "../connections/account-store.ts";
import { knownImapServer } from "../connections/imap-discovery.ts";

export function operationFailure(error: Error): BackendFailure {
  if (isBackendFailure(error)) return error;
  if (
    Predicate.isTagged(error, "NeedsPassword") ||
    Predicate.isTagged(error.cause, "NeedsPassword")
  )
    return new ProviderSignedOut({ message: error.message });
  if (isMailProtocolError(error)) return protocolFailure(error);
  if (isMailProtocolError(error.cause)) return protocolFailure(error.cause, error.message);
  return classify(error);
}

export function reportFailure(channel: string, params: unknown, error: unknown) {
  const failure = error instanceof Error ? operationFailure(error) : undefined;
  if (failure?._tag === "OperationFailed" && Predicate.isTagged(failure.cause, "UserError"))
    return logger.failure(
      "handlers",
      `${channel} failed`,
      failure.cause,
      reportTags(channel, params),
    );
  if (Predicate.isTagged(failure?.cause, "SyncCancelled")) return;
  if (
    failure?._tag === "AccountChanged" ||
    failure?._tag === "SignInTimedOutError" ||
    failure?._tag === "ProviderSignedOut"
  )
    logger.info("handlers", `${channel}: ${failure._tag}`, {
      error: failure,
      tags: reportTags(channel, params),
    });
  else if (failure?._tag !== "SignInCancelledError" && !Predicate.isTagged(error, "SyncCancelled"))
    logger.failure("handlers", `${channel} failed`, error, reportTags(channel, params));
}

function reportTags(operation: string, params: unknown): ReportTags {
  const accountId = (params as { accountId?: unknown } | null)?.accountId;
  if (typeof accountId !== "string" || !isAccountId(accountId)) return { operation };
  const provider = providerKindOf(accountId);
  if (provider !== "imap") return { operation, provider };
  return { operation, provider, server: knownImapServer(imapHostOf(accountId)) };
}
