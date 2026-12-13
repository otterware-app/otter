import type { ExtensionManifest } from "@otter/contracts/extensions";
import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import type * as Exit from "effect/Exit";
import * as Cause from "effect/Cause";

import { registerAgentTools } from "../agents/tools/contributed.ts";
import type { AgentTool } from "../agents/tools/tool.ts";
import type { AgentSettings, AgentType } from "../agents/types.ts";
import { backendCache } from "./cache.ts";
import { evaluate } from "./effects.ts";
import type { OperationTable, Router } from "./ipc.ts";
import { logger } from "./logger.ts";
import { isUserExtensionEnabled } from "./modules.ts";

export type ExtensionContext = {
  readonly manifest: ExtensionManifest;
  registerAgent<S extends AgentSettings>(agent: AgentType<S>): void;
  registerTools(tools: readonly AgentTool[]): void;
};

export type ExtensionOperations<Calls> = {
  readonly [K in keyof Calls]: Calls[K] extends (...args: infer P) => infer A
    ? (params: P[0], origin?: number) => Effect.Effect<A, Error>
    : never;
};

export type CoreExtension = {
  manifest: ExtensionManifest;
  operations?: OperationTable;
  activate?(context: ExtensionContext): void | Effect.Effect<void, Error, Scope.Scope>;
};

const agents = backendCache(() => new Map<string, AgentType>());

export function registeredAgents(): ReadonlyMap<string, AgentType> {
  return agents();
}

type Install = () => () => void;

const install = Effect.fn("Extensions.install")(function* (
  router: Router,
  { manifest, operations, activate }: CoreExtension,
) {
  const close = (scope: Scope.Closeable, exit: Exit.Exit<unknown, unknown>) =>
    Scope.close(scope, exit).pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() =>
          logger.error("extensions", manifest.id + " failed to stop", Cause.squash(cause)),
        ),
      ),
    );
  const scope = yield* Effect.acquireRelease(Scope.make(), close);
  const contributions: Install[] = [];
  let open = true;
  function collect(register: Install) {
    if (!open) throw new Error("Contributions must be registered during activation.");
    contributions.push(register);
  }
  const context: ExtensionContext = {
    manifest,
    registerAgent(type) {
      if (type.kind !== manifest.id)
        throw new Error("An extension can only register its own agent.");
      collect(() => {
        const registry = agents();
        if (registry.has(type.kind)) throw new Error("This agent is already registered.");
        registry.set(type.kind, type as unknown as AgentType);
        return () => registry.delete(type.kind);
      });
    },
    registerTools(list) {
      collect(() => registerAgentTools(list, () => isUserExtensionEnabled(manifest)));
    },
  };
  const prepare = Effect.gen(function* () {
    for (const [channel, run] of Object.entries(operations ?? {}))
      collect(() => router.contribute(channel, run, manifest.kind === "agent"));
    const setup = yield* evaluate(() => activate?.(context));
    if (setup) yield* setup;
    open = false;
    for (const register of contributions) {
      yield* Effect.acquireRelease(evaluate(register), (release) =>
        Effect.sync(() => {
          release();
        }),
      );
    }
  });
  const result = yield* Effect.exit(Scope.provide(prepare, scope));
  open = false;
  if (result._tag === "Failure") {
    yield* close(scope, result);
    if (Cause.hasInterruptsOnly(result.cause)) return yield* Effect.failCause(result.cause);
    logger.error("extensions", manifest.id + " didn't activate", Cause.squash(result.cause));
  }
});

/** Manifest order decides collisions, including when activation is asynchronous. */
export const activateExtensions = (router: Router, extensions: readonly CoreExtension[]) =>
  Effect.forEach(extensions, (extension) => install(router, extension), { discard: true });
