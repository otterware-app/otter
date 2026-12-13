import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import type * as Scope from "effect/Scope";

import { openAgents } from "../agents/start.ts";
import { openCalendar } from "../calendar/start.ts";
import { Identity, identityLayer, type AccountImport } from "../identity/start.ts";
import { Mail, mailLayer } from "../mail/start.ts";
import { openPreferences } from "../preferences/start.ts";
import { followErrorReportsConfig } from "../support/error-reports.ts";
import { reports, support } from "../support/operations.ts";
import { BackendScope } from "./background.ts";
import { activateExtensions, type CoreExtension } from "./extensions.ts";
import { hostLayer } from "./host.ts";
import { createRouter, transport, type OperationTable, type Router } from "./ipc.ts";
import type { CoreModule } from "./modules.ts";
import type { Platform } from "./platform.ts";
import { drainWrites } from "./writes.ts";

export type CoreOptions = AccountImport & {
  modules?: readonly CoreModule[];
  operations?: OperationTable;
};

const Backend = Context.Service<{ router: Router; scope: Scope.Scope }>("otter/Backend");

function backendLayer(extensions: readonly CoreExtension[], options: CoreOptions) {
  return Layer.effect(
    Backend,
    Effect.gen(function* () {
      const identity = yield* Identity;
      const mail = yield* Mail;
      const calendar = yield* openCalendar;
      const preferences = yield* openPreferences;
      const agents = yield* openAgents;

      const router = createRouter();
      if (mail) router.bind("gmail", mail.operations);
      if (calendar) router.bind("calendar", calendar.operations);
      router.bind("otter", identity.operations);
      router.bind("connections", identity.connections);
      router.bind("chats", agents.chats);
      router.bind("agent", agents.operations);
      router.bind("settings", preferences.settings);
      router.bind("preferences", preferences.preferences);
      router.bind("keybindings", preferences.keybindings);
      router.bind("support", support);
      router.bind("errorReports", reports);
      for (const [name, run] of Object.entries(options.operations ?? {}))
        router.contribute(name, run);

      yield* activateExtensions(router, extensions);
      yield* agents.follow;
      yield* identity.follow;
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
      return { router, scope: yield* Effect.scope };
    }),
  );
}

export type Core = ReturnType<typeof transport> & { shutdown(): Promise<void> };

export async function startCore(
  platform: Platform,
  extensions: readonly CoreExtension[] = [],
  options: CoreOptions = {},
): Promise<Core> {
  // Mail adapters can restore mailboxes during load and need the current account first.
  const services = Layer.provideMerge(mailLayer, identityLayer(options));
  const layer = backendLayer(extensions, options).pipe(
    Layer.provide(services),
    Layer.provide(hostLayer(platform, options.modules)),
  );
  const runtime = ManagedRuntime.make(layer);
  try {
    const { router, scope } = await runtime.runPromise(Backend);
    const remote = transport(router, (operation) =>
      runtime.runPromise(Effect.provideService(operation, BackendScope, scope)),
    );
    let closed = false;
    const stopped = "Otter's backend has stopped.";
    return {
      channels: () => (closed ? [] : router.channels()),
      invoke: (...args) => (closed ? Promise.reject(new Error(stopped)) : remote.invoke(...args)),
      call: (...args) => (closed ? Promise.resolve({ error: stopped }) : remote.call(...args)),
      shutdown: () => {
        closed = true;
        return runtime.dispose();
      },
    };
  } catch (error) {
    await runtime.dispose();
    throw error;
  }
}
