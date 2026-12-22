import { z } from "zod";
import {
  GMAIL_ACCESS_MISSING_MESSAGE,
  GOOGLE_UNAVAILABLE_MESSAGE,
  SIGNED_OUT_MESSAGE,
} from "@otter/runtime/identity/google";
import type { ErrorKind } from "../provider.ts";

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

export function isSyncPreconditionFailure(path: string, status: number, body: string): boolean {
  if (status !== 400) return false;
  // A stale history cursor is a 404. Retry a refused read without resetting the feed.
  if (path !== "/labels" && !path.startsWith("/history?")) return false;
  return (
    /FAILED_PRECONDITION|failedPrecondition/.test(body) ||
    gmailErrorMessage(body) === "Precondition check failed."
  );
}

const refusal = z.object({ error: z.object({ message: z.string().nullish() }).nullish() });

export function gmailErrorMessage(body: string): string {
  try {
    return refusal.parse(JSON.parse(body)).error?.message?.trim() ?? "";
  } catch {
    return body.trim().slice(0, 200);
  }
}

export class GmailApiError extends Error {
  constructor(
    readonly status: number,
    statusText: string,
    readonly body: string,
    readonly retryAfterMs = 0,
  ) {
    const reason = isRateLimited(status, body)
      ? "Gmail is limiting requests for this account right now. Try again in a minute."
      : gmailErrorMessage(body);
    super(`Gmail API error: ${status} ${statusText}${reason ? `: ${reason}` : ""}`);
    this.name = "GmailApiError";
  }

  get missingScope(): boolean {
    return isScopeMissing(this.status, this.body);
  }

  get rateLimited(): boolean {
    return isRateLimited(this.status, this.body);
  }
}

function isRateLimitError(err: unknown): boolean {
  return err instanceof GmailApiError && err.rateLimited;
}

export function isNetworkError(err: unknown): boolean {
  if (!(err instanceof Error) || err instanceof GmailApiError) return false;
  return (
    err.name === "TimeoutError" ||
    err.name === "AbortError" ||
    // Expo's fetch on iOS: a body still being read when the timeout aborts it (the app slept through it).
    /fetch failed|request has been canceled|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|network/i.test(
      `${err.message} ${String(err.cause ?? "")}`,
    )
  );
}

export function errorKind(err: unknown): ErrorKind | null {
  if (isRateLimitError(err)) return "rateLimit";
  if (isNetworkError(err) || isGoogleUnavailable(err)) return "network";
  if (err instanceof GmailApiError && err.status === 404) return "notFound";
  if (isSignInError(err)) return "auth";
  return null;
}

function isGoogleUnavailable(err: unknown): boolean {
  return String(err).includes(GOOGLE_UNAVAILABLE_MESSAGE);
}

function isSignInError(err: unknown): boolean {
  if (err instanceof GmailApiError) {
    return err.status === 401 || err.missingScope;
  }
  const text = String(err);
  return (
    text.includes(SIGNED_OUT_MESSAGE) ||
    text.includes(GMAIL_ACCESS_MISSING_MESSAGE) ||
    text.includes("Google sign-in expired")
  );
}

export function describeError(err: unknown): string {
  if (isRateLimitError(err)) return "Gmail is limiting requests right now. Retrying shortly";
  if (isNetworkError(err)) return "Can't reach Gmail. Retrying when the connection is back";
  if (isGoogleUnavailable(err))
    return "Google sign-in is having trouble right now. Retrying shortly";
  const text = String(err);
  if (text.includes(SIGNED_OUT_MESSAGE) || text.includes("Google sign-in expired")) {
    return SIGNED_OUT_MESSAGE;
  }
  if (text.includes(GMAIL_ACCESS_MISSING_MESSAGE)) return GMAIL_ACCESS_MISSING_MESSAGE;
  if (err instanceof GmailApiError) {
    if (err.status === 401) {
      return "Gmail rejected this account's sign-in. Sign in to it again";
    }
    if (err.status >= 500) return "Gmail is having trouble right now. Retrying shortly";
    let detail = "";
    try {
      detail = (JSON.parse(err.body) as { error?: { message?: string } }).error?.message ?? "";
    } catch {
      // not JSON: fall back to the status alone
    }
    return `Gmail error ${err.status}${detail ? `: ${detail.slice(0, 160)}` : ""}`;
  }
  return text.length > 240 ? `${text.slice(0, 240)}…` : text;
}
