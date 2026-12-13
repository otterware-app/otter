import * as Effect from "effect/Effect";
import { attempt } from "@otter/shared/effects";
import { failureDetail, NotificationFailure } from "./notification-connections.ts";

export type Json = Record<string, unknown>;

export async function json(url: string, token: string, options: RequestInit = {}): Promise<Json> {
  const call =
    /\/(profile|watch|history|messages|subscriptions|mailFolders)\b/.exec(
      new URL(url).pathname,
    )?.[1] ?? "api";
  try {
    return await Effect.runPromise(
      attempt((signal) => request(url, token, options, call, signal)).pipe(
        Effect.timeoutOrElse({
          duration: 8000,
          orElse: () => Effect.fail(new NotificationFailure(false, undefined, `${call} timeout`)),
        }),
        Effect.withSpan("Notifications.read", { attributes: { call } }),
      ),
    );
  } catch (error) {
    // A slow provider is a temporary failure: the alarm retries it after its backoff.
    if (error instanceof DOMException && error.name === "TimeoutError")
      throw new NotificationFailure(false, undefined, `${call} timeout`);
    throw error;
  }
}

async function request(
  url: string,
  token: string,
  options: RequestInit,
  call: string,
  signal: AbortSignal,
): Promise<Json> {
  const response = await fetch(url, {
    ...options,
    redirect: "manual",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      Prefer: 'IdType="ImmutableId"',
      ...options.headers,
    },
    signal,
  });
  if (!response.ok) {
    if (response.status === 404) throw new MissingResource();
    const body = (await response.json().catch(() => null)) as {
      error?: { errors?: { reason?: string }[]; status?: string };
    } | null;
    // Gmail uses 403 for quota limits too. Those need retry, not fresh consent.
    const quota =
      body?.error?.errors?.some((e) =>
        [
          "rateLimitExceeded",
          "userRateLimitExceeded",
          "dailyLimitExceeded",
          "quotaExceeded",
        ].includes(e.reason ?? ""),
      ) || body?.error?.status === "RESOURCE_EXHAUSTED";
    const reauthorize = response.status === 401 || (response.status === 403 && !quota);
    throw new NotificationFailure(
      reauthorize,
      undefined,
      failureDetail(call, response.status, body?.error?.errors?.[0]?.reason),
    );
  }
  return response.json() as Promise<Json>;
}

export class MissingResource extends Error {}
