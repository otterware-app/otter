import type { ExtensionManifest } from "@otter/contracts/extensions";
import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import * as FiberSet from "effect/FiberSet";
import * as ScopedRef from "effect/ScopedRef";
import type * as Exit from "effect/Exit";
import * as Cause from "effect/Cause";

import { registerAgentTools, type AgentTool } from "./tools.ts";
import type { AgentSettings, AgentType } from "@otter/contracts/agent-provider";
import { registerConnectionProvider, type ConnectionProvider } from "./connections/registry.ts";
import { backendState } from "./scope.ts";
import { evaluate } from "./effects.ts";
import type { OperationTable, OperationRegistry } from "./operations.ts";
import { logger } from "./logger.ts";
import { isUserExtensionEnabled, onExtensionChange } from "./modules.ts";
import { observers, toolChanges } from "./observers.ts";
import { subscribe, supervised } from "./background.ts";

export type ExtensionContext = {
  readonly manifest: ExtensionManifest;
  registerAgent<S extends AgentSettings>(agent: AgentType<S>): void;
  registerConnectionProvider(provider: ConnectionProvider): void;
  registerTools(tools: readonly AgentTool[], available?: () => boolean): void;
};

export type ExtensionOperations<Calls> = {
  readonly [K in keyof Calls]: Calls[K] extends (...args: infer P) => infer A
    ? (params: P[0], origin?: number) => Effect.Effect<A, Error>
    : never;
};

export type CoreExtension = {
  manifest: ExtensionManifest;
  operations?: OperationTable;
  accountOperations?: OperationTable;
  start?: Effect.Effect<void, Error, Scope.Scope>;
  activate?(context: ExtensionContext): void | Effect.Effect<void, Error, Scope.Scope>;
};

const agents = backendState(() => ({
  all: new Map<string, AgentType>(),
  enabled: new Map<string, AgentType>(),
}));
const agentTypesChanged = observers<string>("agent types");
export const onAgentTypesChanged = agentTypesChanged.subscribe;

/** Secret cleanup and sync need field definitions even when a provider can't run. */
export function registeredAgents(
  which: "enabled" | "all" = "enabled",
): ReadonlyMap<string, AgentType> {
  return agents.current()[which];
}

export const watchExtension = Effect.fn("Extensions.watch")(function* (
  manifest: ExtensionManifest,
  start?: CoreExtension["start"],
) {
  let active: symbol | undefined;
  const changes = new Set<(enabled: boolean) => void>();
  const change = (token?: symbol) => {
    if (active === token) return;
    active = token;
    for (const listener of changes) listener(!!token);
  };
  const jobs = start ? yield* ScopedRef.make<void>(() => undefined) : undefined;
  const run = jobs ? yield* FiberSet.makeRuntime() : undefined;
  let requested: symbol | undefined;
  const switchJobs = (token?: symbol) =>
    Effect.gen(function* () {
      if (!jobs || !start) return;
      yield* ScopedRef.set(jobs, token ? start : Effect.void);
      if (requested === token) change(token);
    });
  yield* subscribe(() => {
    const stop = onExtensionChange(manifest, (enabled) => {
      requested = enabled ? Symbol() : undefined;
      if (!requested || !run) change(requested);
      if (run) run(supervised("Extensions." + manifest.id, switchJobs(requested)));
    });
    return () => {
      stop();
      requested = undefined;
      active = undefined;
      changes.clear();
    };
  });
  if (isUserExtensionEnabled(manifest)) {
    requested = Symbol();
    if (jobs) yield* switchJobs(requested);
    else change(requested);
  }
  return {
    current: () => active,
    follow(listener: (enabled: boolean) => void) {
      changes.add(listener);
      return () => changes.delete(listener);
    },
  };
});

type Activity = Effect.Success<ReturnType<typeof watchExtension>>;
type Install = (activity: Activity) => () => void;

const install = Effect.fn("Extensions.install")(function* (
  registry: OperationRegistry,
  { manifest, operations, accountOperations, activate, start }: CoreExtension,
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
  const declared = {
    agent: new Set(manifest.contributes.agentTypes?.map(({ id }) => id)),
    provider: new Set(manifest.contributes.connectionProviders?.map(({ id }) => id)),
    tool: new Set(manifest.contributes.tools?.map(({ id }) => id)),
  };
  function claim(kind: keyof typeof declared, id: string) {
    if (!declared[kind].delete(id)) throw new Error(`Undeclared or duplicate ${kind}: ${id}.`);
  }
  let open = true;
  function collect(register: Install) {
    if (!open) throw new Error("Contributions must be registered during activation.");
    contributions.push(register);
  }
  const context: ExtensionContext = {
    manifest,
    registerAgent(type) {
      claim("agent", type.kind);
      collect((activity) => {
        const registry = agents.current();
        const definition = type as unknown as AgentType;
        if (registry.all.has(type.kind)) throw new Error("This agent is already registered.");
        registry.all.set(type.kind, definition);
        if (activity.current()) registry.enabled.set(type.kind, definition);
        const stop = activity.follow((enabled) => {
          if (enabled) registry.enabled.set(type.kind, { ...definition });
          else registry.enabled.delete(type.kind);
          agentTypesChanged.notify(type.kind);
        });
        return () => {
          stop();
          registry.enabled.delete(type.kind);
          registry.all.delete(type.kind);
        };
      });
    },
    registerConnectionProvider(provider) {
      claim("provider", provider.id);
      collect(({ current }) => registerConnectionProvider(provider, current));
    },
    registerTools(list, available) {
      for (const tool of list) claim("tool", tool.name);
      collect(({ current, follow }) => {
        const remove = registerAgentTools(list, () => !available || available(), current);
        const stop = follow(() => toolChanges.notify());
        return () => {
          stop();
          remove();
        };
      });
    },
  };
  const prepare = Effect.gen(function* () {
    for (const [channel, run] of Object.entries(operations ?? {}))
      collect(({ current }) => registry.contribute(channel, run, false, current));
    for (const [channel, run] of Object.entries(accountOperations ?? {}))
      collect(({ current }) => registry.contribute(channel, run, true, current));
    const setup = yield* evaluate(() => activate?.(context));
    if (setup) yield* setup;
    open = false;
    for (const [kind, ids] of Object.entries(declared)) {
      if (ids.size)
        return yield* Effect.fail(new Error(`Missing ${kind}: ${[...ids].join(", ")}.`));
    }
    const activity = yield* watchExtension(manifest, start);
    for (const register of contributions) {
      yield* Effect.acquireRelease(
        evaluate(() => register(activity)),
        (release) =>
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
export const activateExtensions = (
  registry: OperationRegistry,
  extensions: readonly CoreExtension[],
) => Effect.forEach(extensions, (extension) => install(registry, extension), { discard: true });
