import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";

import { backendCache } from "./cache.ts";
import { asError } from "./effects.ts";
import { broadcast } from "./events.ts";

export const WRITE_BUDGET_MS = 4_000;
const underway = backendCache(() => new Set<Fiber.Fiber<unknown, Error>>());

export const writesUnderway = (): boolean => underway().size > 0;
export const drainWrites = Effect.gen(function* () {
  const active = underway();
  while (active.size) yield* Fiber.awaitAll([...active]);
});

function track<A>(fiber: Fiber.Fiber<A, Error>) {
  const active = underway();
  active.add(fiber);
  fiber.addObserver(() => active.delete(fiber));
  return fiber;
}

/** Device commits must settle before the host releases its keychain and database. */
export const commit = Effect.fnUntraced(function* <A>(work: Effect.Effect<A, Error>) {
  const fiber = yield* Effect.forkDetach(work, { startImmediately: true });
  return yield* Fiber.join(track(fiber));
});

/** An accepted write belongs to the backend. A deadline or a closing window can stop waiting
 * for it, but cancelling delivery at that point risks a duplicate on retry. */
export const withinBudget = Effect.fn("Writes.withinBudget")(function* <A>(
  write: Effect.Effect<A, Error>,
  onLate: (exit: Exit.Exit<A, Error>) => void,
) {
  const fiber = track(yield* Effect.forkDetach(write, { startImmediately: true }));
  const watch = () => {
    fiber.addObserver(onLate);
  };
  const outcome = yield* Fiber.await(fiber).pipe(
    Effect.timeoutOption(WRITE_BUDGET_MS),
    Effect.onInterrupt(() => Effect.sync(watch)),
  );
  if (Option.isNone(outcome)) {
    watch();
    return Option.none<A>();
  }
  return Option.some(yield* outcome.value);
});

export const settleWrite = Effect.fn("Mail.settleWrite")(function* (
  channel: string,
  write: Effect.Effect<unknown, Error>,
  revert?: Effect.Effect<void, Error>,
) {
  const result = yield* withinBudget(
    revert ? write.pipe(Effect.onError(() => Effect.orDie(revert))) : write,
    (exit) => {
      if (Exit.isFailure(exit)) {
        const { message } = asError(Cause.squash(exit.cause));
        broadcast("gmail:write-failed", { channel, message });
      }
    },
  );
  return Option.isNone(result) ? { ok: true as const, pending: true } : { ok: true as const };
});
