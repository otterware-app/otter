import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { Backend } from "@otter/contracts/rpc/groups";
import { requestClient } from "@otter/contracts/rpc/transport";
import { startCore as start } from "./core.ts";

export type Core = Awaited<ReturnType<typeof startCore>>;
export async function startCore(...args: Parameters<typeof start>) {
  const backend = await start(...args);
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
export { setPlatform, type Platform } from "@otter/runtime/platform";
export { drainWrites, writesUnderway } from "@otter/runtime/writes";

export async function workspaceToolNames() {
  const sources = await Promise.all([
    import("@otter/extension-mail/manifest"),
    import("@otter/extension-calendar/manifest"),
    import("@otter/extension-browser/manifest"),
  ]);
  return sources.flatMap(({ manifest }) => (manifest.contributes.tools ?? []).map(({ id }) => id));
}
