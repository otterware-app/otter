import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as RcRef from "effect/RcRef";
import * as Scope from "effect/Scope";
import { attempt } from "@otter/core/extension-kit";
import { agentWorkspace } from "@otter/otter-desktop/extension-kit";
import { CodexAppServer } from "./codex-app-server.ts";
import type { CodexSettings } from "./settings.ts";

export const serverFor = (settings: CodexSettings) =>
  Effect.acquireRelease(
    Effect.gen(function* () {
      const cwd = yield* attempt(agentWorkspace);
      return yield* attempt((signal) => CodexAppServer.start(settings, cwd, signal));
    }),
    (server) => Effect.sync(() => server.kill()),
    { interruptible: true },
  );

// Calls for skills and history can overlap. Only the last release starts the idle timeout.
export function utilityServer() {
  const scope = Scope.makeUnsafe();
  let current: RcRef.RcRef<CodexAppServer, Error> | undefined;
  const lifetime = new AbortController();
  function use<T>(settings: CodexSettings, fn: (server: CodexAppServer) => Promise<T>) {
    if (lifetime.signal.aborted) return Promise.reject(new Error("Codex stopped."));
    const ref = (current ??= Effect.runSync(
      Scope.provide(
        RcRef.make({
          acquire: serverFor(settings),
          idleTimeToLive: 60_000,
        }),
        scope,
      ),
    ));
    const request = Effect.scoped(
      Effect.gen(function* () {
        let server = yield* RcRef.get(ref);
        if (!server.alive) {
          yield* RcRef.invalidate(ref);
          server = yield* RcRef.get(ref);
        }
        return yield* attempt(() => fn(server));
      }),
    );
    return Effect.runPromise(request, { signal: lifetime.signal });
  }
  return {
    use,
    stop() {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      Effect.runFork(Scope.close(scope, Exit.void));
    },
  };
}
