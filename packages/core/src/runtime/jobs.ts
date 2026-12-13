import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

/** One job per key. A second caller can join it without taking ownership of it. */
export function jobsByKey<Key, A = void, E = never>() {
  const running = new Map<Key, Fiber.Fiber<A, E>>();
  const settled = Effect.suspend(() => Effect.asVoid(Fiber.awaitAll([...running.values()])));
  return {
    has: (key: Key) => running.has(key),
    get: (key: Key) => running.get(key),
    keys: () => running.keys(),
    settled,
    cancelAll() {
      for (const fiber of running.values()) fiber.interruptUnsafe();
    },
    start(key: Key, work: Effect.Effect<A, E>) {
      const current = running.get(key);
      if (current) return current;
      // A synchronous provider may call us back before the job has been registered.
      const fiber = Effect.runFork(Effect.andThen(Effect.yieldNow, work));
      running.set(key, fiber);
      fiber.addObserver(() => running.delete(key));
      return fiber;
    },
  };
}
