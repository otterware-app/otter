import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import type * as Scope from "effect/Scope";

import { manifest as mailManifest } from "@otter/extension-mail/manifest";
import { manifest as calendarManifest } from "@otter/extension-calendar/manifest";
import { selectedSubject } from "@otter/extension-mail/core/sharing";
import { createCatalog } from "@otter/runtime/catalog/operations";
import { attempt } from "@otter/runtime/effects";
import { agentDelivered } from "@otter/extension-agents/core/sessions";
import { openAgents } from "@otter/extension-agents/core/start";
import { openCalendar } from "@otter/extension-calendar/core/start";
import { Identity, identityLayer, type AccountImport } from "@otter/runtime/identity/start";
import { Mail, mailLayer } from "@otter/extension-mail/core/start";
import { openPreferences } from "@otter/runtime/preferences/start";
import { followErrorReportsConfig } from "@otter/runtime/support/error-reports";
import { reports, support } from "./support/operations.ts";
import { BackendScope } from "@otter/runtime/background";
import { activateExtensions, watchExtension, type CoreExtension } from "@otter/runtime/extensions";
import { Host, hostLayer } from "@otter/runtime/host";
import {
  BackendStopped,
  createRouter,
  transport,
  type OperationTable,
  type Router,
} from "@otter/runtime/ipc";
import type { CoreModule } from "@otter/runtime/modules";
import type { Platform } from "@otter/runtime/platform";
import { drainWrites } from "@otter/runtime/writes";

export type CoreOptions = AccountImport & {
  modules?: readonly CoreModule[];
  operations?: OperationTable;
};

const Backend = Context.Service<{ router: Router; scope: Scope.Scope }>("otter/Backend");

function backendLayer(extensions: readonly CoreExtension[], options: CoreOptions) {
  return Layer.effect(
    Backend,
    Effect.gen(function* () {
      const host = yield* Host;
      const identity = yield* Identity;
      const mail = yield* Mail;
      const calendar = yield* openCalendar;
      const preferences = yield* openPreferences;
      const agents = yield* openAgents;

      const router = createRouter();
      if (mail)
        router.bind("gmail", mail.operations, {
          current: (yield* watchExtension(mailManifest)).current,
          keepOutcome: ["sendMessage", "scheduleMessage", "saveDraft"],
        });
      if (calendar)
        router.bind("calendar", calendar.operations, yield* watchExtension(calendarManifest));
      router.bind("otter", identity.operations);
      router.bind("connections", identity.connections);
      if (host.kind !== "mobile") {
        const privateCatalog = host.privateCatalog
          ? yield* attempt(host.privateCatalog).pipe(Effect.catch(() => Effect.succeed(null)))
          : undefined;
        const catalog = yield* createCatalog({
          platform: host.kind === "web" ? "web" : (host.desktopPlatform ?? "mac"),
          developerMode: host.releaseTrack === "dev",
          privateCatalog,
          selectedSubject: mail ? selectedSubject : undefined,
        });
        router.bind("catalog", catalog.operations);
      }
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
      return { router, scope: yield* Effect.scope };
    }),
  );
}

export type Core = ReturnType<typeof transport> & { shutdown(): Promise<void> };

export function startCore(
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
  return Effect.runPromise(
    runtime.contextEffect.pipe(
      Effect.map((context): Core => {
        const { router, scope } = Context.get(context, Backend);
        let closed = false;
        const remote = transport(router, async (operation) => {
          const exit = await runtime.runPromiseExit(
            Effect.provideService(operation, BackendScope, scope),
          );
          if (exit._tag === "Success") return exit.value;
          if (closed && Cause.hasInterruptsOnly(exit.cause)) throw new BackendStopped();
          throw Cause.squash(exit.cause);
        });
        return {
          channels: () => (closed ? [] : router.channels()),
          invoke: (...args) =>
            closed ? Promise.reject(new BackendStopped()) : remote.invoke(...args),
          call: (...args) =>
            closed
              ? Promise.resolve({ error: new BackendStopped().message })
              : remote.call(...args),
          shutdown: () => {
            closed = true;
            return Effect.runPromise(runtime.disposeEffect);
          },
        };
      }),
      Effect.onError(() => runtime.disposeEffect),
    ),
  );
}
