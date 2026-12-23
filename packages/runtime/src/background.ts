import * as Context from "effect/Context";
import type * as Scope from "effect/Scope";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";

import { evaluate } from "./effects.ts";
import { logger } from "./logger.ts";

export const subscribe = (open: () => () => void) =>
  Effect.acquireRelease(evaluate(open), (unsubscribe) => Effect.sync(unsubscribe)).pipe(
    Effect.asVoid,
  );

export const onShutdown = (release: () => void | Promise<void>) =>
  Effect.addFinalizer(() => Effect.promise(async () => release()));

export function supervised<A, E, R>(name: string, work: Effect.Effect<A, E, R>) {
  return work.pipe(
    Effect.withSpan(name),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.sync(() =>
            logger.failure(name, "Background operation failed", Cause.squash(cause)),
          ),
    ),
  );
}

/** Space runs from completion, so a slow run never overlaps its next tick. */
export function periodic<A, E>(name: string, milliseconds: number, work: Effect.Effect<A, E>) {
  return supervised(name, work).pipe(Effect.repeat(Schedule.spaced(milliseconds)));
}

export const BackendScope = Context.Reference<Scope.Scope | undefined>("otter/BackendScope", {
  defaultValue: () => undefined,
});

export function forkForBackend<A, E, R>(
  work: Effect.Effect<A, E, R>,
  options?: { startImmediately?: boolean },
) {
  return Effect.flatMap(BackendScope, (scope) =>
    scope ? Effect.forkIn(work, scope, options) : Effect.forkDetach(work, options),
  );
}

/** Requests may finish before a refresh. Standalone callers wait when they have no backend scope. */
export function background<A, E>(name: string, work: Effect.Effect<A, E>) {
  return Effect.flatMap(BackendScope, (scope) => {
    const action = supervised(name, work).pipe(Effect.asVoid);
    return scope ? Effect.forkIn(action, scope).pipe(Effect.asVoid) : action;
  });
}
