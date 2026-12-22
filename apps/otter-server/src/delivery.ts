import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

// Each recipient is independent. A failed delivery must not interrupt the remaining recipients.
export const deliverToAll = Effect.fn("Relay.deliverToAll")(function* <T>(
  recipients: readonly T[],
  send: (recipient: T) => Effect.Effect<unknown, Error>,
) {
  const results = yield* Effect.forEach(recipients, (recipient) => Effect.result(send(recipient)), {
    concurrency: 6,
  });
  for (const result of results)
    if (Result.isFailure(result)) return yield* Effect.fail(result.failure);
});
