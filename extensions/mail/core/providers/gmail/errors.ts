import {
  ProviderOffline,
  providerFailure,
  ProviderRateLimited,
  ProviderSignedOut,
  providerRefusal,
  type ProviderFailure,
} from "@otter/runtime/connections/provider-failure";
import * as S from "effect/Schema";
import * as Option from "effect/Option";
import {
  GMAIL_ACCESS_MISSING_MESSAGE,
  GOOGLE_UNAVAILABLE_MESSAGE,
  SIGNED_OUT_MESSAGE,
} from "@otter/runtime/identity/google";
import { isProviderFailure, type OperationFailed } from "@otter/contracts/failures";

function isRateLimited(status: number, body: string): boolean {
  if (status === 429) return true;
  return (
    status === 403 &&
    /rateLimitExceeded|userRateLimitExceeded|RATE_LIMIT_EXCEEDED|Quota exceeded/.test(body)
  );
}

function isScopeMissing(status: number, body: string): boolean {
  return (
    status === 403 &&
    /insufficient(Permissions| authentication scopes)|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(body)
  );
}

function isPreconditionFailure(status: number, body: string): boolean {
  if (status !== 400) return false;
  return (
    /FAILED_PRECONDITION|failedPrecondition/.test(body) ||
    gmailErrorMessage(body) === "Precondition check failed."
  );
}

const refusal = S.Struct({
  error: S.optional(S.NullOr(S.Struct({ message: S.optional(S.NullOr(S.String)) }))),
});
const decodeRefusal = S.decodeUnknownOption(S.fromJsonString(refusal));

export function gmailErrorMessage(body: string): string {
  const decoded = decodeRefusal(body);
  return Option.isNone(decoded)
    ? body.trim().slice(0, 200)
    : (decoded.value.error?.message?.trim() ?? "");
}

export function gmailFailure(
  status: number,
  statusText: string,
  body: string,
  deadline: number | null = null,
): ProviderFailure {
  const limited = isRateLimited(status, body);
  const reason = limited
    ? "Gmail is limiting requests for this account right now. Try again in a minute."
    : gmailErrorMessage(body);
  const message = `Gmail API error: ${status} ${statusText}${reason ? `: ${reason}` : ""}`;
  if (limited) return new ProviderRateLimited({ status, message, retryAt: deadline });
  if (isScopeMissing(status, body))
    return new ProviderSignedOut({ message, status, code: "insufficientPermissions" });
  return providerRefusal(
    status,
    message,
    deadline,
    isPreconditionFailure(status, body) ? "failedPrecondition" : undefined,
  );
}

export function googleFailure(error: Error): ProviderFailure | OperationFailed {
  if (isProviderFailure(error)) return error;
  const { message } = error;
  if (message.includes(GOOGLE_UNAVAILABLE_MESSAGE))
    return new ProviderOffline({ message, code: "internal_failure" });
  if (
    message.includes(SIGNED_OUT_MESSAGE) ||
    message.includes(GMAIL_ACCESS_MISSING_MESSAGE) ||
    message.includes("Google sign-in expired")
  )
    return new ProviderSignedOut({ message });
  return providerFailure(error);
}

export function gmailMessage(error: unknown): string {
  if (!isProviderFailure(error)) return String(error).slice(0, 240);
  const { message, status, code } = error;
  switch (error._tag) {
    case "ProviderRateLimited":
      return "Gmail is limiting requests right now. Retrying shortly";
    case "ProviderSignedOut":
      if (status === 401) return "Gmail rejected this account's sign-in. Sign in to it again";
      return code === "insufficientPermissions" || message === GMAIL_ACCESS_MISSING_MESSAGE
        ? GMAIL_ACCESS_MISSING_MESSAGE
        : SIGNED_OUT_MESSAGE;
    case "ProviderOffline":
    case "ProviderTimedOut":
      if (code === "internal_failure")
        return "Google sign-in is having trouble right now. Retrying shortly";
      if (!status) return "Can't reach Gmail. Retrying when the connection is back";
  }
  if (!status) return message;
  if (status >= 500) return "Gmail is having trouble right now. Retrying shortly";
  const detail = message.split(": ").slice(2).join(": ").slice(0, 160);
  return `Gmail error ${status}${detail ? `: ${detail}` : ""}`;
}
