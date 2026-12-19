import * as Effect from "effect/Effect";
import { attempt } from "@otter/shared/effects";

function restarted(
  error: Error & { retryable?: unknown; overloaded?: unknown },
  retryStorageStartup: boolean,
) {
  if (error.overloaded === true) return false;
  if (error.retryable !== undefined) return error.retryable === true;
  return (
    retryStorageStartup &&
    error.message.startsWith(
      "Internal error while starting up Durable Object storage caused object to be reset; reference = ",
    )
  );
}

/** A reset invalidates the stub itself. Replay once on a fresh one, never on overload. */
export function retryingResetEffect<S, T>(
  stub: () => S,
  call: (stub: S) => Promise<T>,
  { retryStorageStartup = false } = {},
) {
  return attempt(() => call(stub())).pipe(
    Effect.retry({
      times: 1,
      while: (error) => {
        if (!restarted(error, retryStorageStartup)) return false;
        console.warn("Durable Object call retried", { message: error.message });
        return true;
      },
    }),
    Effect.withSpan("Relay.durableObject"),
  );
}

export function retryingReset<S, T>(stub: () => S, call: (stub: S) => Promise<T>): Promise<T> {
  return Effect.runPromise(retryingResetEffect(stub, call));
}
