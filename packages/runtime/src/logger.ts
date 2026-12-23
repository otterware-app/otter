import * as Predicate from "effect/Predicate";
import { isProviderFailure } from "@otter/contracts/failures";
import { isProviderWarning, type ReportTags } from "@otter/shared/error-reports";
import { supportError } from "@otter/shared/support";

import {
  GMAIL_ACCESS_MISSING_MESSAGE,
  GOOGLE_UNAVAILABLE_MESSAGE,
  SIGNED_OUT_MESSAGE,
} from "./identity/google.ts";
import { OUTLOOK_SIGNED_OUT_MESSAGE } from "./identity/microsoft.ts";
import { deviceInfo } from "./services.ts";
import { isMailProtocolError } from "./connections/protocol-errors.ts";
import { OTTER_SIGNED_OUT_MESSAGE } from "./identity/errors.ts";
import { recordSupportError } from "./support/support-errors.ts";

type Level = "debug" | "info" | "warn" | "error";

function log(level: Level, scope: string, message: string, data?: unknown): void {
  recordSupportError(level, scope, message, data);
  deviceInfo().log(level, scope, message, data);
}

/**
 * The network's or the relay's doing, a mailbox to sign in to again, or a message bigger than its
 * server takes: theirs to see, not a bug here.
 */
function expected(message: string, error: unknown): boolean {
  if (isMailProtocolError(error) && error.kind === "tooLarge") return true;
  // The relay reports its own failures; the devices it failed would each report a copy.
  if (isProviderFailure(error) && (isProviderWarning(error._tag) || (error.status ?? 0) >= 500))
    return true;
  const reason = error instanceof Error ? error.message : String(error);
  if (
    reason === SIGNED_OUT_MESSAGE ||
    reason === GMAIL_ACCESS_MISSING_MESSAGE ||
    reason === OUTLOOK_SIGNED_OUT_MESSAGE ||
    reason === OTTER_SIGNED_OUT_MESSAGE
  )
    return true;
  if (reason.startsWith(GOOGLE_UNAVAILABLE_MESSAGE)) return true;
  const category = supportError("", "backend", `${message} ${reason}`)?.category;
  return category === "network" || category === "timeout" || category === "rate limit";
}

/**
 * An error worded for the user that names their own things (a file, a sheet): they see its
 * message, reports never do. A failure says what to report instead (`reported`); without it,
 * it's a refusal theirs to settle (too large, gone), logged as info.
 */
export class UserError extends Error {
  readonly _tag = "UserError";
  constructor(
    message: string,
    readonly reported?: string,
  ) {
    super(message);
  }
}

const isUserError = (error: unknown): error is UserError => Predicate.isTagged(error, "UserError");

function reportable(error: UserError, reported: string): Error {
  const copy = new Error(reported);
  copy.stack = error.stack?.replace(error.message, () => reported);
  return copy;
}

export const logger = {
  debug: (scope: string, message: string, data?: unknown) => log("debug", scope, message, data),
  info: (scope: string, message: string, data?: unknown) => log("info", scope, message, data),
  warn: (scope: string, message: string, data?: unknown) => log("warn", scope, message, data),
  error: (scope: string, message: string, data?: unknown) => log("error", scope, message, data),
  failure: (scope: string, message: string, error: unknown, tags?: ReportTags) => {
    if (isUserError(error)) {
      if (error.reported === undefined) return log("info", scope, message);
      error = reportable(error, error.reported);
    }
    log(
      expected(message, error) ? "warn" : "error",
      scope,
      message,
      tags ? { error, tags } : error,
    );
  },
};
