import type { Port } from "@otter/contracts/rpc/transport";
import { serveBackend } from "@otter/runtime/rpc";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import type * as Scope from "effect/Scope";

import { manifest as mailManifest } from "@otter/extension-mail/manifest";
import { manifest as calendarManifest } from "@otter/extension-calendar/manifest";
import { selectedSubject } from "@otter/extension-mail/core/sharing";
import { createCatalog } from "@otter/runtime/catalog/operations";
import { DeviceInfo, PrivateCatalog } from "@otter/runtime/services";
import { agentDelivered } from "@otter/extension-agents/core/sessions";
import { openAgents } from "@otter/extension-agents/core/start";
import { openCalendar } from "@otter/extension-calendar/core/start";
import { Identity, identityLayer, type AccountImport } from "@otter/runtime/identity/start";
import { Mail, mailLayer } from "@otter/extension-mail/core/start";
import { openPreferences } from "@otter/runtime/preferences/start";
import { followErrorReportsConfig } from "@otter/runtime/support/error-reports";
import { reports, support } from "./support/operations.ts";
import { activateExtensions, watchExtension, type CoreExtension } from "@otter/runtime/extensions";
import type { HostLayer } from "@otter/runtime/host";
import {
  operationRegistry,
  type OperationTable,
  type OperationRegistry,
} from "@otter/runtime/operations";

import { drainWrites } from "@otter/runtime/writes";

export type CoreOptions = AccountImport & {
  operations?: OperationTable;
};

const Backend = Context.Service<{ registry: OperationRegistry; rpc: Port; scope: Scope.Scope }>(
  "otter/Backend",
);

function backendLayer(extensions: readonly CoreExtension[], options: CoreOptions) {
  return Layer.effect(
    Backend,
    Effect.gen(function* () {
      const host = yield* DeviceInfo;
      const identity = yield* Identity;
      const mail = yield* Mail;
      const calendar = yield* openCalendar;
      const preferences = yield* openPreferences;
      const agents = yield* openAgents;

      const registry = operationRegistry();
      if (mail)
        registry.bind("gmail", mail.operations, {
          current: (yield* watchExtension(mailManifest)).current,
          keepOutcome: ["sendMessage", "scheduleMessage", "saveDraft"],
        });
      if (calendar)
        registry.bind("calendar", calendar.operations, yield* watchExtension(calendarManifest));
      registry.bind("otter", identity.operations);
      registry.bind("connections", identity.connections);
      if (host.kind !== "mobile") {
        const privateCatalog = yield* yield* PrivateCatalog;
        const catalog = yield* createCatalog({
          platform: host.kind === "web" ? "web" : (host.desktopPlatform ?? "mac"),
          developerMode: host.releaseTrack === "dev",
          privateCatalog,
          selectedSubject: mail ? selectedSubject : undefined,
        });
        registry.bind("catalog", catalog.operations);
      }
      registry.bind("chats", agents.chats);
      registry.bind("agent", agents.operations);
      registry.bind("settings", preferences.settings);
      registry.bind("preferences", preferences.preferences);
      registry.bind("keybindings", preferences.keybindings);
      registry.bind("support", support);
      registry.bind("errorReports", reports);
      for (const [name, run] of Object.entries(options.operations ?? {}))
        registry.contribute(name, run);

      yield* activateExtensions(registry, extensions);
      yield* agents.follow;
      yield* identity.follow(agentDelivered);
      yield* followErrorReportsConfig;
      yield* preferences.follow;

      // Give the first cache reads uncontested access to SQLite.
      yield* Effect.forkScoped(
        Effect.gen(function* () {
          yield* Effect.sleep(150);
          yield* Effect.forkScoped(agents.start);
          if (mail) yield* mail.start;
          if (calendar) yield* calendar.start;
        }),
      );
      yield* Effect.addFinalizer(() => drainWrites);
      const rpc = yield* serveBackend(registry);
      return { registry, rpc, scope: yield* Effect.scope };
    }),
  );
}

export type Core = Pick<
  ManagedRuntime.ManagedRuntime<never, Error>,
  "runPromise" | "runFork" | "runSync"
> & {
  bindCallback<Args extends unknown[], A>(callback: (...args: Args) => A): (...args: Args) => A;
  rpc: Port;
  channels(): string[];
  shutdown(): Promise<void>;
};

export function openBackend(
  host: HostLayer,
  extensions: readonly CoreExtension[] = [],
  options: CoreOptions = {},
) {
  // Mail adapters can restore mailboxes during load and need the current account first.
  const services = Layer.provideMerge(mailLayer, identityLayer(options));
  const layer = backendLayer(extensions, options).pipe(
    Layer.provide(services),
    Layer.provideMerge(host),
  );
  const runtime = ManagedRuntime.make(layer);
  return Effect.runPromise(
    runtime.contextEffect.pipe(
      Effect.map((context) => {
        const { registry, rpc, scope } = Context.get(context, Backend);
        let closed = false;
        const core: Core = {
          rpc,
          runSync: runtime.runSync,
          runPromise: runtime.runPromise,
          runFork: runtime.runFork,
          bindCallback:
            (callback) =>
            (...args) =>
              runtime.runSync(Effect.sync(() => callback(...args))),
          channels: () => (closed ? [] : registry.channels()),
          shutdown: () => {
            closed = true;
            return runtime.dispose();
          },
        };
        return { core, registry, scope, runtime };
      }),
      Effect.onError(() => runtime.disposeEffect),
    ),
  );
}

export async function startCore(...args: Parameters<typeof openBackend>): Promise<Core> {
  return (await openBackend(...args)).core;
}
