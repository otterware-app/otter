import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
/**
 * One varys agent's connection: an SDK client for this device's grant, made when first needed.
 * It keeps a Live socket that follows threads, the inbox and routines as they change.
 */

import { connect, type Varys } from "@generalpursuit/varys";
import { attempt, evaluate, logger, type AgentContext } from "@otter/core/extension-kit";
import type { ResultAsync } from "neverthrow";

import type { VarysSettings } from "./settings.ts";

/** The grant's token, in the agent's secrets. */
export const TOKEN = "token";

export type VarysConnection = {
  /** The client for this device's grant; null while it isn't paired. */
  client(settings: VarysSettings): Promise<Varys | null>;
  close(): void;
};

export function varysConnection(agent: AgentContext) {
  let current: { key: string; varys: Varys; unsubscribe: () => void } | undefined;
  let closed = false;
  let version = 0;
  let destination: Pick<VarysSettings, "address" | "agentId"> | undefined;
  const exclusive = Semaphore.makeUnsafe(1).withPermits(1);
  function disconnect() {
    const previous = current;
    current = undefined;
    previous?.unsubscribe();
    void previous?.varys.close();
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
    const token = yield* attempt(() => agent.secrets.get(TOKEN));
    if (closed || generation !== version || !token) return null;
    const key = JSON.stringify([settings.address, settings.agentId, token]);
    if (current?.key === key) return current.varys;
    disconnect();
    const made = yield* evaluate(() =>
      connect({
        address: settings.address,
        agentId: settings.agentId,
        token,
        onError: (error) => logger.info("agent", "varys failed", { error: String(error) }),
      }),
    );
    if (made.isErr()) return yield* Effect.fail(new Error(made.error.message));
    current = {
      key,
      varys: made.value,
      unsubscribe: followDefault(() => {
        if (current?.varys === made.value) agent.recheck();
      }, made.value),
    };
    return made.value;
  });
  return {
    client(settings: VarysSettings) {
      return Effect.runPromise(exclusive(clientFor(settings, version)));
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

/** What a call answered, or varys's own message as the error. */
export async function answered<T>(call: ResultAsync<T, { message: string }>): Promise<T> {
  const result = await call;
  if (result.isErr()) throw new Error(result.error.message);
  return result.value;
}

/** A failure as the chat shows it: varys's own message. */
export const failed = (error: { message: string }) => `agent_error: ${error.message}`;
