import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type * as Scope from "effect/Scope";
import { forkForBackend } from "./background.ts";

export function jobsByKey<Key, A = void, E = never>() {
  const running = new Map<Key, Fiber.Fiber<A, E>>();
  const settled = Effect.suspend(() => Effect.asVoid(Fiber.awaitAll([...running.values()])));
  const start = Effect.fnUntraced(function* (
    key: Key,
    work: Effect.Effect<A, E>,
    scope?: Scope.Scope,
  ) {
    const current = running.get(key);
    if (current) return current;
    const fiber = scope ? yield* Effect.forkIn(work, scope) : yield* forkForBackend(work);
    running.set(key, fiber);
    fiber.addObserver(() => running.delete(key));
    return fiber;
  });
  return {
    has: (key: Key) => running.has(key),
    get: (key: Key) => running.get(key),
    keys: () => running.keys(),
    settled,
    start,
    cancelAll() {
      for (const fiber of running.values()) fiber.interruptUnsafe();
    },
  };
}
