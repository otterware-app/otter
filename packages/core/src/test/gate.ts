import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

export function gate() {
  const ready = Deferred.makeUnsafe<void>();
  return {
    promise: Effect.runPromise(Deferred.await(ready)),
    resolve: () => {
      Deferred.doneUnsafe(ready, Effect.void);
    },
  };
}
