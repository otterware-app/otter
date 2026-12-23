import { Secrets } from "../services.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import type { AgentMutation } from "@otter/contracts/agent-sync";
import * as Semaphore from "effect/Semaphore";

import { backendState, captureBackend } from "../scope.ts";
import { logger } from "../logger.ts";
import { undisturbed } from "../sql-client.ts";
import { commit } from "../writes.ts";
import { accountDb, save, savedAs, state } from "./account-store.ts";
import { protectChanges, clearUnusedSecrets, type StoredMutation } from "./outbox-secrets.ts";
import { getOtterUser } from "./otter-account.ts";

// Only a newer, successfully committed connection may survive an earlier refusal.
const secretBinding = S.Union([S.Boolean, S.Struct({ pending: S.Finite })]).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(false))),
);
type SecretBinding = typeof secretBinding.Type;
const bindingOf = (key: string) => savedAs<SecretBinding>(key, secretBinding);
const bind = (key: string, binding: SecretBinding) => save(key, binding);

const keychain = backendState(() => ({
  lock: Semaphore.makeUnsafe(1),
  versions: new Map<string, number>(),
}));

export const withSecretWrite = <A>(work: Effect.Effect<A, Error>) =>
  commit(Semaphore.withPermit(keychain.current().lock, undisturbed(work)));

function secretName(key: string) {
  const [, agent, name] = key.split("/");
  return `agent:${agent}:${name}`;
}

function invalidate(key: string) {
  const { versions } = keychain.current();
  versions.set(key, (versions.get(key) ?? 0) + 1);
}

export const readAgentSecret = Effect.fnUntraced(function* (
  key: string,
  current: Effect.Effect<boolean, Error>,
): Effect.fn.Return<string, Error> {
  const owner = getOtterUser();
  if (!owner || !(yield* current)) return "";
  const user = yield* state("user");
  if (user && user !== owner.id) return "";
  // Only the original account may claim a pairing from an install that didn't track it.
  const recorded = yield* bindingOf(key);
  if (recorded === false || (recorded === null && (yield* state("account-cleared")))) return "";
  const host = captureBackend();
  const { versions } = yield* keychain;
  const version = versions.get(key);
  const value = yield* (yield* Secrets)
    .get(secretName(key))
    .pipe(Effect.catch(() => Effect.succeed(null)));
  if (
    !host() ||
    !value ||
    !(yield* current) ||
    getOtterUser() !== owner ||
    versions.get(key) !== version
  )
    return "";
  if (recorded === null) yield* bind(key, true);
  return value;
}, undisturbed);

type Changes = ReadonlyMap<string, string | null>;

// Keep every affected key unreadable until both keychain and SQLite agree. If a
// provider is replaced mid-write, a key must never be used with the other URL.
export function commitSecrets(
  changes: Changes,
  current: Effect.Effect<boolean, Error>,
  apply: (
    queued: StoredMutation[],
  ) => Effect.Effect<ReadonlyMap<string, number> | undefined, Error>,
  mutations: AgentMutation[] = [],
) {
  const active = captureBackend();
  const owner = getOtterUser();
  const valid = Effect.suspend(() =>
    active() && getOtterUser() === owner ? current : Effect.succeed(false),
  );
  const check = Effect.flatMap(valid, (live) =>
    live ? Effect.void : Effect.fail(new Error("The agent connection changed.")),
  );
  return withSecretWrite(
    Effect.gen(function* () {
      const secrets = yield* Secrets;
      yield* check;
      const sql = yield* accountDb;
      yield* sql.withTransaction(maskSecrets(changes.keys()));
      for (const [key, value] of changes) {
        yield* check;
        if (value === null) yield* secrets.delete(secretName(key));
        else yield* secrets.set(secretName(key), value);
      }
      yield* check;
      const outcome = yield* Effect.result(
        Effect.gen(function* () {
          const queued = yield* protectChanges(mutations, valid);
          yield* check;
          yield* sql.withTransaction(
            Effect.gen(function* () {
              const connections = yield* apply(queued);
              for (const [key, value] of changes) {
                const pending = connections?.get(key.split("/")[1]!);
                yield* bind(key, value !== null && (pending ? { pending } : true));
              }
            }),
          );
        }),
      );
      if (outcome._tag === "Failure") {
        const error = outcome.failure;
        yield* clearUnusedSecrets;
        return yield* Effect.fail(error);
      }
    }),
  );
}

export const maskSecrets = Effect.fnUntraced(function* (keys: Iterable<string>, through?: number) {
  for (const key of keys) {
    if (through !== undefined) {
      const binding = yield* bindingOf(key);
      if (binding && typeof binding === "object" && binding.pending > through) continue;
    }
    invalidate(key);
    yield* bind(key, false);
  }
});

// Run under the same lock as applying a relay response, so pending local changes
// are replayed over that response before any key reaches the keychain.
export const saveRemoteSecrets = Effect.fnUntraced(function* (
  changes: Changes,
  agents: Set<string>,
) {
  const active = captureBackend();
  const owner = getOtterUser();
  const current = () => active() && owner === getOtterUser();
  const secrets = yield* Secrets;
  let ok = true;
  for (const [key, value] of changes) {
    if (!current()) return false;
    const outcome = yield* Effect.result(
      Effect.gen(function* () {
        const name = secretName(key);
        const changed =
          value === null ||
          (yield* secrets.get(name).pipe(Effect.catch(() => Effect.succeed(null)))) !== value;
        if (!current()) return false;
        if (value === null) yield* secrets.delete(name);
        else if (changed) yield* secrets.set(name, value);
        if (!current()) return false;
        yield* bind(key, value !== null);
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
  return withSecretWrite(
    Effect.gen(function* () {
      const secrets = yield* Secrets;
      yield* clearUnusedSecrets;
      for (const key of keys) {
        invalidate(key);
        const outcome = yield* Effect.result(secrets.delete(secretName(key)));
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
