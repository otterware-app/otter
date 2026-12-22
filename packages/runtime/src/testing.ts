import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { attempt } from "./effects.ts";

export function gate() {
  const ready = Deferred.makeUnsafe<void>();
  return {
    promise: Effect.runPromise(Deferred.await(ready)),
    resolve: () => {
      Deferred.doneUnsafe(ready, Effect.void);
    },
  };
}

/** A function that answers with an Effect, as a test double answers it: with a promise. */
export type Promised<F> = F extends (...args: infer P) => Effect.Effect<infer A, infer _E>
  ? (...args: P) => Promise<A>
  : F;

/** The Effect a caller expects, from a test double written with promises. */
export const answering =
  <P extends unknown[], A>(double: (...args: P) => PromiseLike<A>) =>
  (...args: P) =>
    attempt(async () => double(...args));
