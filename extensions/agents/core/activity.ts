import * as Clock from "effect/Clock";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as Scope from "effect/Scope";
import { BackendScope } from "@otter/runtime/background";
import { captureContext } from "@otter/runtime/scope";

export const makeAgentActivity = Effect.gen(function* () {
  const parent = yield* BackendScope;
  const scope = parent ? yield* Scope.fork(parent) : yield* Scope.make();
  const fibers = yield* Scope.provide(FiberSet.make(), scope);
  const run = yield* FiberSet.runtime(fibers)();
  const promise = yield* FiberSet.runtimePromise(fibers)();
  const signal = yield* Scope.provide(Effect.abortSignal, scope);
  const clock = yield* Clock.Clock;
  const close = Effect.runForkWith(yield* Effect.context());
  return {
    scope,
    run,
    promise,
    now: () => clock.currentTimeMillisUnsafe(),
    owned<A, E>(work: Effect.Effect<A, E>) {
      return Effect.suspend(() => Fiber.join(run(work)));
    },
    get closed() {
      return signal.aborted;
    },
    after(ms: number, action: () => void) {
      return run(Effect.delay(Effect.sync(action), ms));
    },
    close() {
      if (!signal.aborted) close(Scope.close(scope, Exit.void));
    },
  };
});

export function agentActivity() {
  return Effect.runSyncWith(captureContext())(makeAgentActivity);
}

export type AgentActivity = ReturnType<typeof agentActivity>;
