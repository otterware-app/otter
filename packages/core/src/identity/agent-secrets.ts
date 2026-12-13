import type { AgentMutation } from "@otter/contracts/agent-sync";
import * as Semaphore from "effect/Semaphore";

import { backendCache, captureBackend } from "../runtime/cache.ts";
import { attempt } from "../runtime/effects.ts";
import { logger } from "../runtime/logger.ts";
import { platform } from "../runtime/platform.ts";
import { runCommit } from "../runtime/writes.ts";
import { accountDb, setState, state, transaction } from "./account-store.ts";
import { protectChanges, clearUnusedSecrets, type StoredMutation } from "./outbox-secrets.ts";
import { getOtterUser } from "./otter-account.ts";

// Only a newer, successfully committed connection may survive an earlier refusal.
type SecretBinding = boolean | { pending: number };

const keychain = backendCache(() => ({
  lock: Semaphore.makeUnsafe(1),
  versions: new Map<string, number>(),
}));

export const withSecretWrite = <A>(work: () => Promise<A>) =>
  runCommit(Semaphore.withPermit(keychain().lock, attempt(work)));

function secretName(key: string) {
  const [, agent, name] = key.split("/");
  return `agent:${agent}:${name}`;
}

function invalidate(key: string) {
  const { versions } = keychain();
  versions.set(key, (versions.get(key) ?? 0) + 1);
}

export async function readAgentSecret(key: string, current: () => boolean): Promise<string> {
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
  const value = await platform()
    .secrets.get(secretName(key))
    .catch(() => null);
  if (!host() || !value || !current() || getOtterUser() !== owner || versions.get(key) !== version)
    return "";
  if (recorded === null) setState(key, true);
  return value;
}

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
  return withSecretWrite(async () => {
    check();
    const db = accountDb();
    transaction(db, () => maskSecrets(changes.keys()));
    for (const [key, value] of changes) {
      check();
      if (value === null) await secrets.delete(secretName(key));
      else await secrets.set(secretName(key), value);
    }
    check();
    try {
      const queued = await protectChanges(mutations, valid);
      check();
      transaction(db, () => {
        const connections = apply(queued);
        for (const [key, value] of changes) {
          const pending = connections?.get(key.split("/")[1]!);
          setState(key, value !== null && (pending ? { pending } : true));
        }
      });
    } catch (error) {
      await clearUnusedSecrets(db);
      throw error;
    }
  });
}

export function writeDeviceSecret(key: string, value: string | null, current = () => true) {
  return commitSecrets(new Map([[key, value]]), current, () => undefined);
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
export async function saveRemoteSecrets(changes: Changes, agents: Set<string>) {
  const active = captureBackend();
  const owner = getOtterUser();
  const current = () => active() && owner === getOtterUser();
  const { secrets } = platform();
  let ok = true;
  for (const [key, value] of changes) {
    if (!current()) return false;
    try {
      const name = secretName(key);
      const changed = value === null || (await secrets.get(name).catch(() => null)) !== value;
      if (!current()) return false;
      if (value === null) await secrets.delete(name);
      else if (changed) await secrets.set(name, value);
      if (!current()) return false;
      setState(key, value !== null);
      if (changed) agents.add(key.split("/")[1]!);
    } catch (error) {
      ok = false;
      logger.failure("agent-sync", "Couldn't keep an agent's secret", error, { phase: "sync" });
    }
  }
  return ok;
}

export function clearSecrets(keys: Iterable<string>) {
  const { secrets } = platform();
  return withSecretWrite(async () => {
    await clearUnusedSecrets(accountDb());
    for (const key of keys) {
      invalidate(key);
      try {
        await secrets.delete(secretName(key));
      } catch (error) {
        logger.failure("agent-sync", "Couldn't remove an agent's secret", error, { phase: "sync" });
      }
    }
  });
}
