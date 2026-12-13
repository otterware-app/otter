import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

/** Reserve all affected keys in one step. Waiting for locks one by one allows two
 * operations with overlapping key sets to overtake each other or deadlock. */
export function serialByKeys<Key>() {
  const active = new Map<Key, Set<Deferred.Deferred<void>>>();

  return <A, E, R>(keys: Iterable<Key>, work: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const done = Deferred.makeUnsafe<void>();
        const earlier = new Set<Deferred.Deferred<void>>();
        const reserved = new Set(keys);
        for (const key of reserved) {
          const pending = active.get(key) ?? new Set<Deferred.Deferred<void>>();
          for (const wait of pending) earlier.add(wait);
          pending.add(done);
          active.set(key, pending);
        }
        return { done, earlier, reserved };
      }),
      ({ earlier }) =>
        Effect.forEach(earlier, (wait) => Deferred.await(wait), { discard: true }).pipe(
          Effect.andThen(work),
        ),
      ({ done, reserved }) =>
        Effect.sync(() => {
          for (const key of reserved) {
            const pending = active.get(key);
            pending?.delete(done);
            if (!pending?.size) active.delete(key);
          }
          Deferred.doneUnsafe(done, Effect.void);
        }),
    );
}

export function serialBy<Key>() {
  const reserve = serialByKeys<Key>();
  return <A, E, R>(key: Key, work: Effect.Effect<A, E, R>) => reserve([key], work);
}
