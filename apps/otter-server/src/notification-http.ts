import { transportFailure } from "./delivery.ts";
import * as Option from "effect/Option";
import * as Data from "effect/Data";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { attempt, evaluate } from "@otter/shared/effects";
import { failureDetail, NotificationFailure } from "./notification-connections.ts";

export class MissingResource extends Data.TaggedError("MissingResource") {}
const refused = S.Struct({
  error: S.Struct({
    errors: S.optional(
      S.NullOr(
        S.Array(
          S.NullOr(S.Struct({ reason: S.optional(S.NullOr(S.String)) })).pipe(
            S.catchDecoding(() => Effect.succeed(Option.some(null))),
          ),
        ),
      ),
    ),
    status: S.optional(S.NullOr(S.String)),
  }),
});
const readRefusal = S.decodeUnknownOption(refused);
export type ReadFailure = Error | NotificationFailure | MissingResource;
export function json<A>(
  read: (value: unknown) => Effect.Effect<A, S.SchemaError>,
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
        const body = Option.getOrUndefined(
          readRefusal(yield* attempt(() => response.json()).pipe(Effect.orElseSucceed(() => null))),
        );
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
      return yield* read(value);
    }).pipe(
      Effect.mapError(transportFailure),
      Effect.timeout(8000),
      Effect.catchTag("TimeoutError", () =>
        Effect.fail(new NotificationFailure(false, undefined, `${call} timeout`)),
      ),
      Effect.withSpan("Notifications.read", { attributes: { call } }),
    );
  });
}
