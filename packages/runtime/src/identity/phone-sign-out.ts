import { Secrets } from "../services.ts";
import { isProviderFailure } from "@otter/contracts/failures";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import { backendState, captureBackend } from "../scope.ts";
import { evaluate } from "../effects.ts";
import { logger } from "../logger.ts";
import { commit } from "../writes.ts";

import { request } from "./relay-transport.ts";

const PENDING = "otter-pending-sign-outs";
const writes = backendState(() => Semaphore.makeUnsafe(1));

const pending = Effect.fnUntraced(function* (): Effect.fn.Return<string[], Error> {
  const raw = yield* (yield* Secrets).get(PENDING);
  const tokens: unknown = yield* evaluate(() => JSON.parse(raw ?? "[]"));
  return Array.isArray(tokens) ? tokens.filter((token) => typeof token === "string" && token) : [];
});

function update(change: (tokens: Set<string>) => void) {
  return commit(
    Semaphore.withPermit(
      writes.current(),
      Effect.gen(function* () {
        const tokens = new Set(yield* pending());
        change(tokens);
        if (tokens.size) yield* (yield* Secrets).set(PENDING, JSON.stringify([...tokens]));
        else yield* (yield* Secrets).delete(PENDING);
      }),
    ),
  );
}

// A 401 means the old session has already ended. Only outages need another attempt.
function retryIfUnreachable(error: Error) {
  if (!isProviderFailure(error) || !error.status || error.status >= 500) return Effect.fail(error);
  return Effect.void;
}

const end = Effect.fnUntraced(function* (token: string, current: () => boolean) {
  yield* request("DELETE", "/v1/push/device", { token }).pipe(Effect.catch(retryIfUnreachable));
  if (!current()) return;
  yield* request("POST", "/v1/auth/sign-out", { token, body: {} }).pipe(
    Effect.catch(retryIfUnreachable),
  );
});

export const endPhoneSession = Effect.fnUntraced(function* (
  token: string,
): Effect.fn.Return<void, Error> {
  const current = captureBackend();
  const outcome = yield* Effect.result(end(token, current));
  if (outcome._tag === "Failure") {
    const error = outcome.failure;
    if (!current()) return;
    logger.failure(
      "otter-account",
      "Couldn't end the relay session; retrying at next start",
      error,
    );
    yield* update((tokens) => tokens.add(token));
  }
});

export const retryPhoneSignOuts = Effect.fnUntraced(function* (): Effect.fn.Return<void, Error> {
  const current = captureBackend();
  const outcome = yield* Effect.result(
    Effect.gen(function* () {
      const ended = new Set<string>();
      for (const token of yield* pending()) {
        if (!current()) return;
        const result = yield* Effect.result(end(token, current));
        if (result._tag === "Success") ended.add(token);
      }
      if (current() && ended.size)
        yield* update((tokens) => {
          for (const token of ended) tokens.delete(token);
        });
    }),
  );
  if (outcome._tag === "Failure") {
    const error = outcome.failure;
    if (current())
      logger.failure("otter-account", "Couldn't end sessions signed out offline", error);
  }
});
