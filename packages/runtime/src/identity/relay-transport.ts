import * as Option from "effect/Option";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { attempt } from "../effects.ts";
import { requestTimeout } from "../pool.ts";
import { platform } from "../platform.ts";
import {
  connectionFailure,
  providerRefusal,
  retryAt,
  type ProviderFailure,
} from "../connections/provider-failure.ts";
import { OperationFailed } from "@otter/contracts/failures";

const refusal = S.Struct({ error: S.optional(S.String) });
const readRefusalOption = S.decodeUnknownOption(refusal);

export const request = Effect.fnUntraced(function* <T = unknown>(
  method: string,
  route: string,
  opts: { body?: unknown; token?: string | null; signal?: AbortSignal } = {},
  host = platform(),
): Effect.fn.Return<T, OperationFailed | ProviderFailure> {
  return yield* Effect.acquireUseRelease(
    Effect.sync(() => requestTimeout(20_000, opts.signal)),
    ({ signal }) =>
      Effect.gen(function* () {
        const response = yield* attempt(() =>
          fetch(`${host.relayUrl}${route}`, {
            method,
            credentials: host.relaySession === "cookie" ? "include" : "omit",
            headers: {
              ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
              ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
            },
            body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
            signal,
          }),
        ).pipe(
          Effect.mapError((err) =>
            connectionFailure(err, `Can't reach Otter's servers (${String(err)}).`),
          ),
        );
        if (!response.ok) {
          const raw = yield* attempt(() => response.json()).pipe(
            Effect.catch(() => Effect.succeed(null)),
          );
          const error = Option.getOrUndefined(readRefusalOption(raw))?.error;
          return yield* Effect.fail(
            providerRefusal(
              response.status,
              error || `The relay answered ${response.status}.`,
              retryAt(response.headers.get("Retry-After")),
            ),
          );
        }
        return response.status === 204
          ? null
          : yield* attempt(() => response.json()).pipe(
              Effect.mapError((error) => new OperationFailed({ message: error.message })),
            );
      }),
    (deadline, exit) =>
      Effect.sync(() => (exit._tag === "Failure" ? deadline.abort() : deadline.done())),
  );
});
