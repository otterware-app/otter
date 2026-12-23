import * as S from "effect/Schema";
import {
  isProviderFailure,
  withCause,
  OperationFailed,
  RequestFailure,
  ProviderOffline,
  ProviderTimedOut,
  ProviderSignedOut,
  ProviderRateLimited,
  ProviderNotFound,
  ProviderRefused,
  type ProviderFailure,
} from "@otter/contracts/failures";
export {
  ProviderOffline,
  ProviderTimedOut,
  ProviderSignedOut,
  ProviderRateLimited,
  ProviderNotFound,
  ProviderRefused,
  ProviderFailure,
} from "@otter/contracts/failures";

export function retryAt(header: string | null, now: number): number | null {
  if (!header?.trim()) return null;
  const seconds = Number(header);
  const time = Number.isNaN(seconds) ? Date.parse(header) : now + seconds * 1000;
  return Number.isFinite(time) ? time : null;
}

export function connectionFailure(
  error: Error,
  message = error.message,
): ProviderTimedOut | ProviderOffline {
  const details = { message };
  return error.name === "TimeoutError" ||
    error.name === "AbortError" ||
    /ETIMEDOUT/.test(error.message)
    ? new ProviderTimedOut(details)
    : new ProviderOffline(details);
}

export function providerRefusal(
  status: number,
  message: string,
  retryAt: number | null,
  code?: string,
): ProviderFailure {
  const fields = { status, message, code };
  if (status === 401) return new ProviderSignedOut(fields);
  if (status === 429) return new ProviderRateLimited({ ...fields, retryAt });
  if (status === 404 || code === "ErrorItemNotFound") return new ProviderNotFound(fields);
  if (status === 408 || status === 504) return new ProviderTimedOut(fields);
  if (status === 502) return new ProviderOffline(fields);
  return new ProviderRefused(fields);
}

export function providerFailure(error: Error): ProviderFailure | OperationFailed {
  if (isProviderFailure(error) || S.is(OperationFailed)(error)) return error;
  if (
    error.name === "TimeoutError" ||
    error.name === "AbortError" ||
    /fetch failed|request has been canceled|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|network/i.test(
      `${error.message} ${String(error.cause ?? "")}`,
    )
  )
    return connectionFailure(error);
  return withCause(new OperationFailed({ message: error.message }), error);
}
export function requestFailure(error: Error): RequestFailure {
  return S.is(RequestFailure)(error) ? error : providerFailure(error);
}

export function syncReason(error: unknown) {
  if (!isProviderFailure(error)) return null;
  switch (error._tag) {
    case "ProviderSignedOut":
      return "auth";
    case "ProviderRateLimited":
      return "rateLimit";
    case "ProviderOffline":
    case "ProviderTimedOut":
      return "network";
    case "ProviderNotFound":
      return "notFound";
    case "ProviderRefused":
      return null;
  }
}
