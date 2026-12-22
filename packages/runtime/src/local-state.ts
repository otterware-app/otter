import * as Effect from "effect/Effect";
import * as SynchronizedRef from "effect/SynchronizedRef";
import { evaluate } from "./effects.ts";
import { readJson, writeJson } from "./json-file.ts";
import { backendCache, captureBackend } from "./cache.ts";

/** One in-memory snapshot per host. Readers never see a change that failed to reach disk. */
export function localState<A extends object>(
  name: string,
  initial: (stored: A | null) => A,
  publish?: (value: A) => void,
) {
  const state = backendCache(() => {
    const ref = SynchronizedRef.makeUnsafe<A | undefined>(undefined);
    const current = captureBackend();
    const check = Effect.suspend(() =>
      current() ? Effect.void : Effect.fail(new Error("The storage host has closed.")),
    );
    const load = (cached: A | undefined) =>
      Effect.gen(function* () {
        yield* check;
        if (cached !== undefined) return cached;
        const stored = yield* readJson<A>(name);
        yield* check;
        const value = yield* evaluate(() => initial(stored));
        publish?.(value);
        return value;
      });
    return { ref, check, load };
  });

  const read = Effect.gen(function* () {
    const { ref, load } = state();
    const cached = yield* SynchronizedRef.get(ref);
    if (cached !== undefined) return cached;
    return yield* SynchronizedRef.modifyEffect(ref, (value) =>
      Effect.map(load(value), (v) => [v, v] as const),
    );
  });

  const modify = <B>(
    edit: (current: A) => readonly [B, A],
    assertActive: (() => void) | Effect.Effect<void, Error> = Effect.void,
  ) =>
    Effect.gen(function* () {
      const active = typeof assertActive === "function" ? evaluate(assertActive) : assertActive;
      const { ref, check } = state();
      const initial = yield* read;
      return yield* SynchronizedRef.modifyEffect(ref, (cached) =>
        Effect.gen(function* () {
          yield* check;
          const current = cached ?? initial;
          yield* active;
          const [result, next] = yield* evaluate(() => edit(current));
          if (next !== current) {
            yield* writeJson(name, next);
            yield* check;
            // The account can change while its device file is being written. Restore the
            // prior snapshot before the next writer gets the lock.
            yield* active.pipe(
              Effect.catch((error) =>
                writeJson(name, current).pipe(Effect.andThen(Effect.fail(error))),
              ),
            );
            publish?.(next);
          }
          return [result, next] as const;
        }),
      );
    }).pipe(Effect.uninterruptible, Effect.withSpan("Storage.modify"));

  return { read, modify };
}
