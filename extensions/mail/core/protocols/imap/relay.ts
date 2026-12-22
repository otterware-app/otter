import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { unlessAborted } from "@otter/runtime/pool";
import { openImap, type ImapOptions, type ImapUpdate, type ScopedImapClient } from "./client.ts";
export type ImapClient = Awaited<ReturnType<typeof connectImap>>;
export function connectImap(options: ImapOptions, signal?: AbortSignal) {
  const scope = Scope.makeUnsafe();
  const release = Scope.close(scope, Exit.void);
  return Effect.runPromise(
    unlessAborted(openImap(options), signal).pipe(
      Scope.provide(scope),
      Effect.onError(() => release),
      Effect.map((client) => ({
        capabilities: client.capabilities,
        status: (path: string) => Effect.runPromise(client.status(path)),
        idle: (onUpdate: (update: ImapUpdate) => void) =>
          Effect.runPromise(
            client.idle(onUpdate).pipe(
              Scope.provide(scope),
              Effect.map((session) => ({
                done: Effect.runPromise(session.done),
                stop: () => Effect.runPromise(session.stop()),
              })),
            ),
          ),
        list: () => Effect.runPromise(client.list()),
        select: (...args: Parameters<ScopedImapClient["select"]>) =>
          Effect.runPromise(client.select(...args)),
        fetch: (...args: Parameters<ScopedImapClient["fetch"]>) =>
          Effect.runPromise(client.fetch(...args)),
        close: () => {
          client.close();
          Effect.runFork(release);
        },
      })),
    ),
  );
}
