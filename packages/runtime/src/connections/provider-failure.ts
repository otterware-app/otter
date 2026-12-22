import * as S from "effect/Schema";

const details = { message: S.String, status: S.optional(S.Int), code: S.optional(S.String) };

export class ProviderSignedOut extends S.TaggedError<ProviderSignedOut>()(
  "ProviderSignedOut",
  details,
) {}
export class ProviderOffline extends S.TaggedError<ProviderOffline>()("ProviderOffline", details) {}
export class ProviderTimedOut extends S.TaggedError<ProviderTimedOut>()(
  "ProviderTimedOut",
  details,
) {}
export class ProviderRateLimited extends S.TaggedError<ProviderRateLimited>()(
  "ProviderRateLimited",
  {
    ...details,
    /** Unix milliseconds. Null when the provider gave no deadline. */
    retryAt: S.NullOr(S.Finite),
  },
) {}
export class ProviderRefused extends S.TaggedError<ProviderRefused>()("ProviderRefused", details) {}
export class ProviderNotFound extends S.TaggedError<ProviderNotFound>()(
  "ProviderNotFound",
  details,
) {}

export const ProviderFailure = S.Union([
  ProviderSignedOut,
  ProviderOffline,
  ProviderTimedOut,
  ProviderRateLimited,
  ProviderRefused,
  ProviderNotFound,
]);
export type ProviderFailure = typeof ProviderFailure.Type;

export function retryAt(header: string | null): number | null {
  if (!header?.trim()) return null;
  const seconds = Number(header);
  const time = Number.isNaN(seconds) ? Date.parse(header) : Date.now() + seconds * 1000;
  return Number.isFinite(time) ? time : null;
}

export function connectionFailure(error: Error): ProviderTimedOut | ProviderOffline {
  const details = { message: error.message };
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
