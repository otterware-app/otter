import * as Effect from "effect/Effect";
import type { AgentMutation } from "@otter/contracts/agent-sync";
import * as Semaphore from "effect/Semaphore";

import { backendCache, captureBackend } from "../cache.ts";
import { attempt, evaluate } from "../effects.ts";
import { logger } from "../logger.ts";
import { platform } from "../platform.ts";
import { commit } from "../writes.ts";
import { accountDb, setState, state, transaction } from "./account-store.ts";
import { protectChanges, clearUnusedSecrets, type StoredMutation } from "./outbox-secrets.ts";
import { getOtterUser } from "./otter-account.ts";

// Only a newer, successfully committed connection may survive an earlier refusal.
type SecretBinding = boolean | { pending: number };

const keychain = backendCache(() => ({
  lock: Semaphore.makeUnsafe(1),
  versions: new Map<string, number>(),
}));

export const withSecretWrite = <A>(work: Effect.Effect<A, Error>) =>
  commit(Semaphore.withPermit(keychain().lock, work));

function secretName(key: string) {
  const [, agent, name] = key.split("/");
  return `agent:${agent}:${name}`;
}

function invalidate(key: string) {
  const { versions } = keychain();
  versions.set(key, (versions.get(key) ?? 0) + 1);
}

export const readAgentSecretEffect = Effect.fnUntraced(function* (
  key: string,
  current: () => boolean,
): Effect.fn.Return<string, Error> {
  const owner = getOtterUser();
  if (!owner || !current()) return "";
  const user = state<string>("user");
  if (user && user !== owner.id) return "";
  // Only the original account may claim a pairing from an install that didn't track it.
  const recorded = state<SecretBinding>(key);
  if (recorded === false || (recorded === null && state("account-cleared"))) return "";
  const host = captureBackend();
  const { versions } = keychain();
  const version = versions.get(key);
  const value = yield* attempt(() => platform().secrets.get(secretName(key))).pipe(
    Effect.catch(() => Effect.succeed(null)),
  );
  if (!host() || !value || !current() || getOtterUser() !== owner || versions.get(key) !== version)
    return "";
  if (recorded === null) yield* evaluate(() => setState(key, true));
  return value;
});
export const readAgentSecret = (...args: Parameters<typeof readAgentSecretEffect>) =>
  Effect.runPromise(readAgentSecretEffect(...args));

type Changes = ReadonlyMap<string, string | null>;

// Keep every affected key unreadable until both keychain and SQLite agree. If a
// provider is replaced mid-write, a key must never be used with the other URL.
export function commitSecrets(
  changes: Changes,
  current: () => boolean,
  apply: (queued: StoredMutation[]) => ReadonlyMap<string, number> | undefined,
  mutations: AgentMutation[] = [],
) {
  const active = captureBackend();
  const { secrets } = platform();
  const owner = getOtterUser();
  const valid = () => active() && getOtterUser() === owner && current();
  const check = () => {
    if (!valid()) throw new Error("The agent connection changed.");
  };
  return withSecretWrite(
    Effect.gen(function* () {
      yield* evaluate(() => check());
      const db = accountDb();
      yield* evaluate(() => transaction(db, () => maskSecrets(changes.keys())));
      for (const [key, value] of changes) {
        yield* evaluate(() => check());
        if (value === null) yield* attempt(() => secrets.delete(secretName(key)));
        else yield* attempt(() => secrets.set(secretName(key), value));
      }
      yield* evaluate(() => check());
      const outcome = yield* Effect.result(
        Effect.gen(function* () {
          const queued = yield* protectChanges(mutations, valid);
          yield* evaluate(() => check());
          yield* evaluate(() =>
            transaction(db, () => {
              const connections = apply(queued);
              for (const [key, value] of changes) {
                const pending = connections?.get(key.split("/")[1]!);
                setState(key, value !== null && (pending ? { pending } : true));
              }
            }),
          );
        }),
      );
      if (outcome._tag === "Failure") {
        const error = outcome.failure;
        yield* clearUnusedSecrets(db);
        return yield* Effect.fail(error);
      }
    }),
  );
}

export function writeDeviceSecret(key: string, value: string | null, current = () => true) {
  return Effect.runPromise(commitSecrets(new Map([[key, value]]), current, () => undefined));
}

export function maskSecrets(keys: Iterable<string>, through?: number) {
  for (const key of keys) {
    if (through !== undefined) {
      const binding = state<SecretBinding>(key);
      if (binding && typeof binding === "object" && binding.pending > through) continue;
    }
    invalidate(key);
    setState(key, false);
  }
}

// Run under the same lock as applying a relay response, so pending local changes
// are replayed over that response before any key reaches the keychain.
export const saveRemoteSecrets = Effect.fnUntraced(function* (
  changes: Changes,
  agents: Set<string>,
) {
  const active = captureBackend();
  const owner = getOtterUser();
  const current = () => active() && owner === getOtterUser();
  const { secrets } = platform();
  let ok = true;
  for (const [key, value] of changes) {
    if (!current()) return false;
    const outcome = yield* Effect.result(
      Effect.gen(function* () {
        const name = secretName(key);
        const changed =
          value === null ||
          (yield* attempt(() => secrets.get(name)).pipe(
            Effect.catch(() => Effect.succeed(null)),
          )) !== value;
        if (!current()) return false;
        if (value === null) yield* attempt(() => secrets.delete(name));
        else if (changed) yield* attempt(() => secrets.set(name, value));
        if (!current()) return false;
        yield* evaluate(() => setState(key, value !== null));
        if (changed) agents.add(key.split("/")[1]!);
      }),
    );
    if (outcome._tag === "Success" && outcome.success === false) return false;
    if (outcome._tag === "Failure") {
      const error = outcome.failure;
      ok = false;
      logger.failure("agent-sync", "Couldn't keep an agent's secret", error, { phase: "sync" });
    }
  }
  return ok;
});

export function clearSecrets(keys: Iterable<string>) {
  const { secrets } = platform();
  return withSecretWrite(
    Effect.gen(function* () {
      yield* clearUnusedSecrets(accountDb());
      for (const key of keys) {
        invalidate(key);
        const outcome = yield* Effect.result(attempt(() => secrets.delete(secretName(key))));
        if (outcome._tag === "Failure") {
          const error = outcome.failure;
          logger.failure("agent-sync", "Couldn't remove an agent's secret", error, {
            phase: "sync",
          });
        }
      }
    }),
  );
}
