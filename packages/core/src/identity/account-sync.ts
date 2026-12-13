import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { attempt } from "../runtime/effects.ts";
import {
  applyMutation,
  prefixEnd,
  secretKey,
  type AgentMutation,
} from "@otter/contracts/agent-sync";

import { backendCache } from "../runtime/cache.ts";
import { touching, store, type Touched } from "./account-replica.ts";
import { exchange } from "./exchange.ts";
import { observers } from "./observers.ts";
import { parts, queueChanges } from "./outbox.ts";
import {
  clearUnusedSecrets,
  protectChanges,
  protectInstalledChanges,
  type StoredMutation,
} from "./outbox-secrets.ts";
import { broadcast } from "../runtime/events.ts";
import { bindAccountEvents } from "../runtime/account-copy.ts";
export { accountDataId } from "../runtime/account-copy.ts";
import { accountDb, ownId, setState, state, transaction } from "./account-store.ts";
import {
  commitSecrets,
  clearSecrets,
  withSecretWrite,
  saveRemoteSecrets,
  maskSecrets,
} from "./agent-secrets.ts";
export { accountDb, transaction } from "./account-store.ts";
export { readAgentSecret, writeDeviceSecret } from "./agent-secrets.ts";
import { logger } from "../runtime/logger.ts";
import type { SqlDatabase } from "../runtime/platform.ts";
import { getOtterUser, RelayError } from "./otter-account.ts";

export const CHATS_CHANGED = "chats:changed";

/** This device, for the settings that are its own and the chats that run on it. */
export const deviceId = () => ownId("device");

/** The id this device had before (its chats name it), kept. */
export function keepDeviceId(id: string): void {
  setState("device", id);
}

/** Before the first import finishes, only the original account may resume it after a restart. */
export function canImportLocalAgents(): boolean {
  const owner = state<string | true>("local-agents");
  return owner === null || owner === getOtterUser()?.id;
}

export function canImportLocalPreferences(): boolean {
  return !state("account-cleared");
}

export function finishLocalAgentImport(): void {
  setState("local-agents", true);
}

/** Restore pending Swift edits under the same exchange client so the relay can deduplicate them. */
export async function restoreAgentOutbox(
  user: string,
  read: (user: string) => Promise<string | null>,
): Promise<void> {
  const owner = getOtterUser();
  if (owner?.id !== user) return;
  const db = accountDb();
  if (state("client") || state("swift-outbox") || db.prepare("SELECT 1 FROM agent_outbox").get())
    return;
  const raw = await read(user);
  if (!raw || getOtterUser() !== owner || state("user") !== user) return;
  const { client, sent, nextId, outbox } = JSON.parse(raw) as {
    client: string;
    sent: number;
    nextId: number;
    outbox: { id: number; mutation: AgentMutation }[];
  };
  if (!client || !Array.isArray(outbox) || outbox.length === 0) return;
  const newest = Math.max(outbox.at(-1)!.id, sent, nextId - 1);
  const current = () => getOtterUser() === owner && state("user") === user;
  await withSecretWrite(async () => {
    if (!current()) return;
    const stored = await protectChanges(
      outbox.map(({ mutation }) => mutation),
      current,
    );
    if (!current()) return;
    if (state("client") || db.prepare("SELECT 1 FROM agent_outbox").get()) {
      await clearUnusedSecrets(db);
      return;
    }
    transaction(db, () => {
      const insert = db.prepare("INSERT INTO agent_outbox (id, mutation) VALUES (?, ?)");
      outbox.forEach(({ id }, index) => insert.run(id, JSON.stringify(stored[index])));
      db.prepare("UPDATE sqlite_sequence SET seq = max(seq, ?) WHERE name = 'agent_outbox'").run(
        newest,
      );
      setState("user", user);
      setState("client", client);
      setState("sent", sent);
      setState("swift-outbox", true);
    });
  });
}

const agentsChanged = observers<{ agents: Set<string>; selected: boolean }>("agents");
const synced = observers<ReadonlySet<string>>("sync");
export const onAgentsChanged = agentsChanged.subscribe;
export const onSynced = synced.subscribe;

/**
 * After the copy catches up, when entries of `kind` arrived from another device, and after each
 * account's first sync here (to give the account what only this device has).
 */
export function onArrived(kind: string, listener: () => void): () => void {
  let account: string | null = null;
  return onSynced((kinds) => {
    const user = getOtterUser()?.id ?? null;
    if (!kinds.has(kind) && user === account) return;
    account = user;
    listener();
  });
}

/** Tells what really changed (an entry written and written back is the same): the windows, the agents. */
async function settle(db: SqlDatabase, touched: Touched, remote: boolean): Promise<void> {
  const chats = new Set<string>();
  const agents = new Set<string>();
  let selected = false;
  const read = db.prepare("SELECT value FROM agent_entries WHERE key = ?");
  for (const [key, before] of touched.before) {
    const row = read.get(key);
    const after = row ? (row.value === null ? null : String(row.value)) : undefined;
    if ((after ?? null) === (before ?? null)) continue;
    const [kind, id] = key.split("/");
    if (remote) coordinator().cycle.arrived.add(kind!);
    if (kind === "chat" || kind === "turn") chats.add(id!);
    else if (kind === "selected") selected = true;
    else if (kind === "agent" || kind === "agent-device" || kind === "secret") agents.add(id!);
  }
  let stored = true;
  if (touched.secrets.size) {
    const owner = getOtterUser();
    stored = await saveRemoteSecrets(touched.secrets, agents);
    if (getOtterUser() !== owner || coordinator().stopped) return;
  }
  if (chats.size > 0) broadcast(CHATS_CHANGED, { ids: [...chats] });
  if (remote && (agents.size > 0 || selected)) agentsChanged.notify({ agents, selected });
  if (!stored && remote) throw new Error("The agent keychain is unavailable.");
}

type MutationOptions = {
  current?: () => boolean;
  deviceSecrets?: ReadonlyMap<string, string | null>;
};

/** Local entries and relay mutations become visible together, after any keychain changes. */
export async function mutate(
  given: AgentMutation[],
  delay = 300,
  options: MutationOptions = {},
): Promise<void> {
  const mutations = given.flatMap(parts);
  const credentials = new Map(options.deviceSecrets);
  for (const change of mutations) {
    if (change.op === "secret.set")
      credentials.set(secretKey(change.agent, change.name), change.value);
  }
  if (!mutations.length && !credentials.size) return;
  const user = getOtterUser();
  const owner = state<string>("user");
  if (owner && owner !== user?.id) {
    if (options.current) throw new Error("The Otter account changed.");
    return;
  }
  const current = options.current ?? (() => true);
  if (!current()) throw new Error("The agent connection changed.");
  const db = accountDb();
  const touched = touching();
  const apply = (queued: StoredMutation[] = mutations) => {
    if (user && !owner) setState("user", user.id);
    const local = store(db, touched);
    for (const mutation of mutations) applyMutation(local, mutation);
    queueChanges(db, queued);
    maskSecrets(touched.secrets.keys());
  };
  if (credentials.size) {
    await commitSecrets(credentials, current, apply, mutations);
    for (const [key, value] of credentials)
      if (touched.secrets.get(key) === value) touched.secrets.delete(key);
  } else transaction(db, apply);
  if (getOtterUser() !== user) return;
  if (touched.secrets.size)
    await withSecretWrite(async () => {
      if (getOtterUser() === user) await settle(db, touched, false);
    });
  else await settle(db, touched, false);
  if (getOtterUser() === user) requestSync(delay);
}

export function ownsAccountData(): boolean {
  const owner = state<string>("user");
  return !owner || owner === getOtterUser()?.id;
}

/** Reads one entry of the copy (never a secret's value). */
export function entry<T>(key: string): T | null | undefined {
  if (!ownsAccountData()) return undefined;
  const row = accountDb().prepare("SELECT value FROM agent_entries WHERE key = ?").get(key);
  if (!row) return undefined;
  return row.value === null ? null : (JSON.parse(String(row.value)) as T);
}

/** The entries under `prefix` that are there (not gone). */
export function entries<T>(prefix: string): { key: string; value: T }[] {
  if (!ownsAccountData()) return [];
  return accountDb()
    .prepare(
      "SELECT key, value FROM agent_entries WHERE key >= ? AND key < ? AND value IS NOT NULL",
    )
    .all(prefix, prefixEnd(prefix))
    .map((row) => ({ key: String(row.key), value: JSON.parse(String(row.value)) as T }));
}

/** A refused session hides the copy for a reconnect. Only a different owner or sign-out erases it. */
export async function selectAccountData(user: string | null, discard = false): Promise<void> {
  if (discard) return clearAccountData();
  if (!user) {
    resetSync();
    bindAccountEvents(state("user") ? ownId("copy") : undefined, false);
    return;
  }
  const owner = state<string>("user");
  if (!owner) setState("user", user);
  else if (owner !== user) await clearAccountData(user);
  const copy = ownId("copy");
  await withSecretWrite(() =>
    protectInstalledChanges(accountDb(), () => state("copy") === copy),
  ).catch((error) =>
    logger.failure("agent-sync", "Couldn't move queued credentials to the keychain", error, {
      phase: "sync",
    }),
  );
  bindAccountEvents(copy);
}

export async function clearAccountData(next?: string): Promise<void> {
  bindAccountEvents();
  resetSync();
  const db = accountDb();
  const secrets = new Map<string, null>();
  transaction(db, () => {
    const owner = state<string>("user");
    if (owner && !state("local-agents")) setState("local-agents", owner);
    setState("account-cleared", true);
    for (const { key } of db
      .prepare(`
      SELECT key FROM agent_entries WHERE key GLOB 'secret/*'
      UNION SELECT key FROM agent_sync_state WHERE key GLOB 'secret/*'
    `)
      .all())
      secrets.set(String(key), null);
    db.exec(
      "DELETE FROM agent_entries; DELETE FROM agent_outbox; DELETE FROM agent_outbox_groups;",
    );
    db.prepare(
      "DELETE FROM agent_sync_state WHERE key IN ('version', 'client', 'user', 'sent', 'copy') OR key GLOB 'secret/*'",
    ).run();
    if (next) setState("user", next);
  });
  await clearSecrets(secrets.keys());
}

type Cycle = {
  timer?: Fiber.Fiber<void>;
  due: number;
  running?: Fiber.Fiber<void>;
  again: boolean;
  failures: number;
  arrived: Set<string>;
};

const freshCycle = (): Cycle => ({ due: 0, again: false, failures: 0, arrived: new Set() });
const coordinator = backendCache(() => ({ stopped: false, cycle: freshCycle() }));
const RETRY_MS = [2_000, 5_000, 15_000, 60_000];

export function openAccountSync() {
  const host = coordinator();
  host.stopped = false;
  return async () => {
    host.stopped = true;
    const running = host.cycle.running;
    resetSync();
    if (running) await Effect.runPromise(Fiber.await(running));
  };
}

function resetSync() {
  const host = coordinator();
  const old = host.cycle;
  host.cycle = freshCycle();
  old.timer?.interruptUnsafe();
  old.running?.interruptUnsafe();
}

export function requestSync(delay = 0): void {
  const host = coordinator();
  const { cycle } = host;
  if (host.stopped || !getOtterUser()) return;
  const due = Date.now() + delay;
  if (cycle.timer && cycle.due <= due) return;
  cycle.timer?.interruptUnsafe();
  cycle.due = due;
  cycle.timer = Effect.runFork(
    Effect.gen(function* () {
      yield* Effect.sleep(delay);
      cycle.timer = undefined;
      if (host.cycle === cycle) yield* Effect.promise(syncAccountData);
    }),
  );
}

function sync(cycle: Cycle) {
  const user = getOtterUser();
  const current = () => coordinator().cycle === cycle && getOtterUser() === user;
  return Effect.gen(function* () {
    if (!user || !current()) return;
    if (state("user") !== user.id) yield* attempt(() => selectAccountData(user.id));
    do {
      cycle.again = false;
      yield* exchange(() => current() && state("user") === user.id, settle);
      if (!current()) return;
    } while (cycle.again);
    cycle.failures = 0;
    const kinds = cycle.arrived;
    cycle.arrived = new Set();
    synced.notify(kinds);
  }).pipe(
    Effect.withSpan("Identity.sync"),
    Effect.catchCause((cause) =>
      Effect.sync(() => {
        if (!current()) return;
        cycle.again = false;
        const err = Cause.squash(cause);
        if (err instanceof RelayError && err.status === 401) return;
        logger.failure("account-sync", "Couldn't sync the Otter account, retrying", err, {
          phase: "sync",
        });
        requestSync(RETRY_MS[Math.min(cycle.failures++, RETRY_MS.length - 1)]);
      }),
    ),
  );
}

/** Share the in-flight exchange, then check for changes that arrived during it. */
export function syncAccountData(): Promise<void> {
  const host = coordinator();
  if (host.stopped || !getOtterUser()) return Promise.resolve();
  const { cycle } = host;
  if (cycle.running) {
    cycle.again = true;
    return Effect.runPromise(Effect.asVoid(Fiber.await(cycle.running)));
  }
  cycle.timer?.interruptUnsafe();
  cycle.timer = undefined;
  const job = Effect.runFork(sync(cycle));
  cycle.running = job;
  job.addObserver(() => {
    cycle.running = undefined;
    if (cycle.again && host.cycle === cycle) requestSync();
  });
  return Effect.runPromise(Effect.asVoid(Fiber.await(job)));
}
