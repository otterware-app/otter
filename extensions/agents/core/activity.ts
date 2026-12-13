import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberSet from "effect/FiberSet";
import * as Scope from "effect/Scope";

/** A provider lives across calls. Its socket listeners and timers end when it is replaced. */
export function agentActivity() {
  const scope = Scope.makeUnsafe();
  const run = Effect.runSync(Scope.provide(FiberSet.makeRuntime<never>(), scope));
  const lifetime = new AbortController();
  return {
    run,
    signal: lifetime.signal,
    get closed() {
      return lifetime.signal.aborted;
    },
    after(ms: number, action: () => void) {
      return run(Effect.delay(Effect.sync(action), ms));
    },
    async wait(ms: number) {
      return Exit.isSuccess(await Effect.runPromise(Fiber.await(run(Effect.sleep(ms)))));
    },
    close() {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      Effect.runFork(Scope.close(scope, Exit.void));
    },
  };
}

export type AgentActivity = ReturnType<typeof agentActivity>;
