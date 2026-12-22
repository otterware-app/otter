import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import * as Scope from "effect/Scope";

/** A provider lives across calls. Its socket listeners and timers end when it is replaced. */
export function agentActivity() {
  const scope = Scope.makeUnsafe();
  const run = Effect.runSync(Scope.provide(FiberSet.makeRuntime<never>(), scope));
  const signal = Effect.runSync(Scope.provide(Effect.abortSignal, scope));
  return {
    run,
    signal,
    get closed() {
      return signal.aborted;
    },
    after(ms: number, action: () => void) {
      return run(Effect.delay(Effect.sync(action), ms));
    },
    wait(ms: number) {
      return Effect.runPromise(Effect.map(Fiber.await(run(Effect.sleep(ms))), Exit.isSuccess));
    },
    close() {
      if (signal.aborted) return;
      Effect.runFork(Scope.close(scope, Exit.void));
    },
  };
}

export type AgentActivity = ReturnType<typeof agentActivity>;
