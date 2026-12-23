import * as Data from "effect/Data";
import * as Predicate from "effect/Predicate";
import {
  type ProviderFailure,
  ProviderSignedOut,
  ProviderRateLimited,
  ProviderOffline,
  ProviderTimedOut,
  ProviderRefused,
} from "./provider-failure.ts";
/** `tooLarge`: the server refused the message for its size, which only its sender can change. */
export type MailErrorKind = "auth" | "network" | "timeout" | "server" | "protocol" | "tooLarge";

export class MailProtocolError extends Error {
  constructor(
    message: string,
    readonly kind: MailErrorKind,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "MailProtocolError";
  }
}

export class NeedsPassword extends Data.TaggedError("NeedsPassword")<{ message: string }> {
  constructor(email: string) {
    super({ message: `Enter the password for ${email} to sync it.` });
  }
}

export const isMailProtocolError = (error: unknown): error is MailProtocolError =>
  error instanceof MailProtocolError;

export const isSignInFailure = (err: unknown): boolean =>
  Predicate.isTagged(err, "NeedsPassword") || (isMailProtocolError(err) && err.kind === "auth");

export function protocolFailure(
  error: MailProtocolError,
  message = error.message,
): ProviderFailure {
  const code = "code" in error && typeof error.code === "string" ? error.code : undefined;
  const fields = { message, code };
  if (error.kind === "auth") return new ProviderSignedOut(fields);
  if (error.kind === "timeout") return new ProviderTimedOut(fields);
  if (error.kind === "network") {
    return /Too many connections/i.test(error.message)
      ? new ProviderRateLimited({ ...fields, retryAt: null })
      : new ProviderOffline(fields);
  }
  if (code === "LIMIT" || code === "UNAVAILABLE" || code === "INUSE")
    return new ProviderRateLimited({ ...fields, retryAt: null });
  return new ProviderRefused(fields);
}
