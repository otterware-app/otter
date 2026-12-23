/**
 * One varys agent's connection: an SDK client for this device's grant, made when first needed.
 * It keeps a Live socket that follows threads, the inbox and routines as they change.
 */

import {
  ProviderRefused,
  ProviderSignedOut,
  ProviderNotFound,
  ProviderRateLimited,
  ProviderTimedOut,
  ProviderOffline,
  type ProviderFailure,
} from "@otter/contracts/failures";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import * as Semaphore from "effect/Semaphore";

import { connect, type Varys } from "@generalpursuit/varys";
import {
  attempt,
  evaluate,
  sdkFetch,
  logger,
  type AgentActivity,
  type AgentContext,
  connectionFailure,
  providerFailure,
} from "@otter/core/extension-kit";
import type { ResultAsync } from "neverthrow";

import type { VarysSettings } from "./settings.ts";

/** The grant's token, in the agent's secrets. */
export const TOKEN = "token";

export type VarysConnection = Pick<ReturnType<typeof varysConnection>, "client" | "close">;

export function varysConnection(agent: AgentContext, activity: AgentActivity) {
  let current: { key: string; varys: Varys; scope: Scope.Closeable } | undefined;
  let closed = false;
  let version = 0;
  let destination: Pick<VarysSettings, "address" | "agentId"> | undefined;
  const exclusive = Semaphore.makeUnsafe(1).withPermits(1);
  function disconnect() {
    const previous = current;
    current = undefined;
    if (previous) activity.run(Scope.close(previous.scope, Exit.void));
  }
  const clientFor = Effect.fn("Varys.connect")(function* (
    settings: VarysSettings,
    generation: number,
  ) {
    if (closed || generation !== version || !settings.address || !settings.agentId) return null;
    if (
      destination &&
      (settings.address !== destination.address || settings.agentId !== destination.agentId)
    )
      return null;
    const token = yield* agent.secrets.get(TOKEN);
    if (closed || generation !== version || !token) return null;
    const key = JSON.stringify([settings.address, settings.agentId, token]);
    if (current?.key === key) return current.varys;
    disconnect();
    const fetch = yield* sdkFetch;
    const made = yield* evaluate(() =>
      connect({
        fetch,
        address: settings.address,
        agentId: settings.agentId,
        token,
        onError: () => logger.info("agent", "varys failed"),
      }),
    );
    if (made.isErr()) return yield* varysFailure(made.error);
    const scope = yield* Scope.fork(activity.scope);
    const varys = made.value;
    yield* Scope.addFinalizer(scope, attempt(() => varys.close()).pipe(Effect.ignore));
    const stop = yield* evaluate(() =>
      followDefault(() => {
        if (current?.varys === varys) agent.recheck();
      }, varys),
    ).pipe(Effect.onError(() => Scope.close(scope, Exit.void)));
    yield* Scope.addFinalizer(scope, Effect.sync(stop));
    current = { key, varys, scope };
    return made.value;
  }, Effect.mapError(providerFailure));
  return {
    client(settings: VarysSettings) {
      return exclusive(clientFor(settings, version));
    },
    reset(settings: VarysSettings) {
      version++;
      destination = settings;
      disconnect();
    },
    get version() {
      return version;
    },
    close() {
      closed = true;
      version++;
      disconnect();
    },
  };
}

/** The owner's default model moves on their own devices: the picker's mark moves with it. */
function followDefault(recheck: () => void, varys: Varys) {
  let shown: string | undefined;
  return varys.models.watchSettings((view) => {
    if (view.status !== "fresh") return;
    const now = JSON.stringify(view.value.defaults ?? null);
    if (shown !== undefined && shown !== now) recheck();
    shown = now;
  });
}

const viewRefused = S.is(
  S.Struct({ code: S.Literal("view_refused"), error: S.Struct({ code: S.String }) }),
);

function varysFailure({ code, message }: { code: string; message: string }): ProviderFailure {
  const details = { code, message };
  switch (code.toUpperCase()) {
    case "SIGNED_OUT":
    case "UNAUTHENTICATED":
    case "UNAUTHORIZED":
      return new ProviderSignedOut(details);
    case "OFFLINE":
    case "CLOSED":
    case "UNREACHABLE":
      return new ProviderOffline(details);
    case "TIMEOUT":
    case "TIMED_OUT":
      return new ProviderTimedOut(details);
    case "LIMIT_REACHED":
    case "RATE_LIMITED":
      return new ProviderRateLimited({ ...details, retryAt: null });
    case "ROUTINE_NOT_FOUND":
    case "THREAD_NOT_FOUND":
    case "INBOX_ITEM_NOT_FOUND":
    case "RECEIPT_NOT_FOUND":
    case "NOT_FOUND":
      return new ProviderNotFound(details);
    default:
      return new ProviderRefused(details);
  }
}

/** What a call answered, or varys's own message as the error. */
export const answered = Effect.fnUntraced(function* <T>(
  call: () => ResultAsync<T, { code: string; message: string }>,
  redact?: string,
): Effect.fn.Return<T, ProviderFailure> {
  const message = (text: string) => (redact ? text.replaceAll(redact, "[redacted]") : text);
  const result = yield* attempt(call).pipe(
    Effect.mapError((error) => connectionFailure(error, message(error.message))),
  );
  if (result.isErr()) {
    const failure = result.error;
    const code = viewRefused(failure) ? failure.error.code : failure.code;
    return yield* varysFailure({ code, message: message(failure.message) });
  }
  return result.value;
});

/** A failure as the chat shows it: varys's own message. */
export const failed = (error: { message: string }) => `agent_error: ${error.message}`;
