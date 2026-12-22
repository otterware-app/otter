import * as Data from "effect/Data";
import { z } from "zod";
import * as Effect from "effect/Effect";
import { attempt, evaluate } from "@otter/shared/effects";
import { failureDetail, NotificationFailure } from "./notification-connections.ts";

export class MissingResource extends Data.TaggedError("MissingResource") {}
const refused = z.object({
  error: z.object({
    errors: z.array(z.object({ reason: z.string().nullish() }).nullable().catch(null)).nullish(),
    status: z.string().nullish(),
  }),
});
export type ReadFailure = Error | NotificationFailure | MissingResource;
export function json<A>(
  schema: z.ZodType<A>,
  url: string,
  token: string,
  options: RequestInit = {},
): Effect.Effect<A, ReadFailure> {
  return Effect.gen(function* () {
    const path = yield* evaluate(() => new URL(url).pathname);
    const call =
      /\/(profile|watch|history|messages|subscriptions|mailFolders)\b/.exec(path)?.[1] ?? "api";
    return yield* Effect.gen(function* () {
      const response = yield* attempt((signal) =>
        fetch(url, {
          ...options,
          redirect: "manual",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            Prefer: 'IdType="ImmutableId"',
            ...options.headers,
          },
          signal,
        }),
      );
      if (!response.ok) {
        if (response.status === 404) return yield* new MissingResource();
        const body = refused.safeParse(
          yield* attempt(() => response.json()).pipe(Effect.orElseSucceed(() => null)),
        ).data;
        // Gmail uses 403 for quota limits too. Those need retry, not fresh consent.
        const quota =
          body?.error?.errors?.some((e) =>
            [
              "rateLimitExceeded",
              "userRateLimitExceeded",
              "dailyLimitExceeded",
              "quotaExceeded",
            ].includes(e?.reason ?? ""),
          ) || body?.error?.status === "RESOURCE_EXHAUSTED";
        const reauthorize = response.status === 401 || (response.status === 403 && !quota);
        return yield* new NotificationFailure(
          reauthorize,
          undefined,
          failureDetail(call, response.status, body?.error?.errors?.[0]?.reason),
        );
      }
      const value = yield* attempt(() => response.json());
      return yield* evaluate(() => schema.parse(value));
    }).pipe(
      Effect.timeout(8000),
      Effect.mapError((error) =>
        error.name === "TimeoutError"
          ? new NotificationFailure(false, undefined, `${call} timeout`)
          : error,
      ),
      Effect.withSpan("Notifications.read", { attributes: { call } }),
    );
  });
}
