import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { Backend } from "@otter/contracts/rpc/groups";
import { requestClient } from "@otter/contracts/rpc/transport";
import { hostLayer } from "@otter/runtime/host";
import type { CoreModule } from "@otter/runtime/modules";
import type { Platform } from "@otter/runtime/platform";
import { RuntimeResources } from "@otter/runtime/scope";
import { useTestBackend } from "@otter/runtime/test-host";
import { openBackend, type CoreOptions } from "./core.ts";

export type TestCoreOptions = CoreOptions & {
  modules?: readonly CoreModule[];
  context?: Context.Context<never>;
};

export async function openTestBackend(
  host: Platform,
  extensions: Parameters<typeof openBackend>[1] = [],
  { modules, context, ...options }: TestCoreOptions = {},
) {
  const layer = hostLayer(host, modules);
  const backend = await openBackend(
    context ? Layer.provideMerge(layer, Layer.succeedContext(context)) : layer,
    extensions,
    options,
  );
  useTestBackend(host, backend.runtime.runSync(RuntimeResources).current);
  return backend;
}

export type Core = Awaited<ReturnType<typeof startCore>>;
export async function startCore(...args: Parameters<typeof openTestBackend>) {
  const { core: backend } = await openTestBackend(...args);
  const scope = Scope.makeUnsafe();
  const request = requestClient(Backend, backend.rpc, scope);
  return {
    ...backend,
    invoke: <T = unknown>(channel: string, params?: unknown) =>
      Effect.runPromise(request(channel, params)) as Promise<T>,
    async shutdown() {
      await backend.shutdown();
      await Effect.runPromise(Scope.close(scope, Exit.void));
    },
  };
}

export * as accountStore from "@otter/runtime/connections/account-store";
export * as mailStore from "@otter/extension-mail/core/storage/mail-store";
export { bindAccountEvents } from "@otter/runtime/account-copy";
export type { Platform } from "@otter/runtime/platform";
export { setTestHost } from "@otter/runtime/test-host";
export { drainWrites, writesUnderway } from "@otter/runtime/writes";

export async function workspaceToolNames() {
  const sources = await Promise.all([
    import("@otter/extension-mail/manifest"),
    import("@otter/extension-calendar/manifest"),
    import("@otter/extension-browser/manifest"),
  ]);
  return sources.flatMap(({ manifest }) => (manifest.contributes.tools ?? []).map(({ id }) => id));
}

export {
  testHttpClient,
  setTestHttpClient,
  testClock,
  mockHttp,
  mockTransport,
} from "@otter/runtime/testing";
