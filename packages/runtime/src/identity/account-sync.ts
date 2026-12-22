import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import * as Fiber from "effect/Fiber";
import { evaluate } from "../effects.ts";
import {
  applyMutation,
  prefixEnd,
  secretKey,
  SELECTED_KEY,
  type AgentMutation,
} from "@otter/contracts/agent-sync";

import { clearCatalog } from "../catalog/store.ts";
import { backendCache } from "../cache.ts";
import { touching, store, type Touched } from "./account-replica.ts";
import { exchange } from "./exchange.ts";
import { observers } from "../observers.ts";
import { parts, queueChanges } from "./outbox.ts";
import { protectInstalledChanges, restoreAgentOutbox, type ReadOutbox } from "./outbox-import.ts";
import type { StoredMutation } from "./outbox-secrets.ts";
import { broadcast } from "../events.ts";
import { bindAccountEvents } from "../account-copy.ts";
export { accountDataId } from "../account-copy.ts";
import { accountDb, ownId, setState, state, transaction } from "./account-store.ts";
import {
  commitSecrets,
  clearSecrets,
  withSecretWrite,
  saveRemoteSecrets,
  maskSecrets,
} from "./agent-secrets.ts";
export { accountDb, transaction } from "./account-store.ts";
export { readAgentSecret, commitSecrets } from "./agent-secrets.ts";
import { logger } from "../logger.ts";
import type { SqlDatabase } from "../platform.ts";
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
  const owner = state("local-agents");
  return owner === null || owner === getOtterUser()?.id;
}

export function canImportLocalPreferences(): boolean {
  return !state("account-cleared");
}

export function finishLocalAgentImport(): void {
  setState("local-agents", true);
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

function reallyChangedKeys(db: SqlDatabase, { before }: Touched): string[] {
  const read = db.prepare("SELECT value FROM agent_entries WHERE key = ?");
  const valueNow = (key: string) => {
    const value = read.get(key)?.value ?? null;
    return value === null ? null : String(value);
  };
  return [...before].filter(([key, was]) => valueNow(key) !== (was ?? null)).map(([key]) => key);
}

const CHAT_KINDS = new Set(["chat", "turn"]);
const AGENT_KINDS = new Set(["agent", "agent-device", "secret"]);

function idsOf(keys: string[], kinds: ReadonlySet<string>): Set<string> {
  const parts = keys.map((key) => key.split("/"));
  return new Set(parts.filter(([kind]) => kinds.has(kind!)).map(([, id]) => id!));
}

const announceChanges = Effect.fnUntraced(function* (
  db: SqlDatabase,
  touched: Touched,
  remote: boolean,
): Effect.fn.Return<void, Error> {
  const keys = reallyChangedKeys(db, touched);
  const chats = idsOf(keys, CHAT_KINDS);
  const agents = idsOf(keys, AGENT_KINDS);
  const selected = keys.includes(SELECTED_KEY);
  if (remote) for (const key of keys) coordinator().cycle.arrived.add(key.split("/")[0]!);
  let stored = true;
  if (touched.secrets.size) {
    const owner = getOtterUser();
    stored = yield* saveRemoteSecrets(touched.secrets, agents);
    if (getOtterUser() !== owner || coordinator().stopped) return;
  }
  if (chats.size > 0) broadcast(CHATS_CHANGED, { ids: [...chats] });
  if (!remote) return;
  if (agents.size > 0 || selected) agentsChanged.notify({ agents, selected });
  if (!stored) return yield* Effect.fail(new Error("The agent keychain is unavailable."));
});

type MutationOptions = {
  current?: () => boolean;
  deviceSecrets?: ReadonlyMap<string, string | null>;
};

/** Local entries and relay mutations become visible together, after any keychain changes. */
export const mutate = Effect.fnUntraced(function* (
  given: AgentMutation[],
  delay = 300,
  options: MutationOptions = {},
): Effect.fn.Return<void, Error> {
  const mutations = given.flatMap(parts);
  const credentials = new Map(options.deviceSecrets);
  for (const change of mutations) {
    if (change.op === "secret.set")
      credentials.set(secretKey(change.agent, change.name), change.value);
  }
  if (!mutations.length && !credentials.size) return;
  const user = getOtterUser();
  const owner = state("user");
  if (owner && owner !== user?.id) {
    if (options.current) return yield* Effect.fail(new Error("The Otter account changed."));
    return;
  }
  const current = options.current ?? (() => true);
  if (!current()) return yield* Effect.fail(new Error("The agent connection changed."));
  const db = accountDb();
  const touched = touching();
  const apply = (queued: StoredMutation[] = mutations) => {
    if (user && !owner) setState("user", user.id);
    const local = store(db, touched);
    for (const mutation of mutations) applyMutation(local, mutation);
    const connections = queueChanges(db, queued);
    maskSecrets(touched.secrets.keys());
    return connections;
  };
  if (credentials.size) {
    yield* commitSecrets(credentials, current, apply, mutations);
    for (const [key, value] of credentials)
      if (touched.secrets.get(key) === value) touched.secrets.delete(key);
  } else yield* evaluate(() => transaction(db, apply));
  if (getOtterUser() !== user) return;
  if (touched.secrets.size)
    yield* withSecretWrite(
      Effect.gen(function* () {
        if (getOtterUser() === user) yield* announceChanges(db, touched, false);
      }),
    );
  else yield* announceChanges(db, touched, false);
  if (getOtterUser() === user) requestSync(delay);
});

export function ownsAccountData(): boolean {
  const owner = state("user");
  return !owner || owner === getOtterUser()?.id;
}

/** Reads one entry of the copy (never a secret's value). */
function savedEntry(key: string) {
  if (!ownsAccountData()) return undefined;
  return accountDb().prepare("SELECT value FROM agent_entries WHERE key = ?").get(key);
}

/** Undefined when there never was one, null once it's removed. */
export function entry<A>(key: string, schema: S.ConstraintDecoder<A>): A | null | undefined {
  const row = savedEntry(key);
  if (!row) return undefined;
  return row.value === null ? null : S.decodeUnknownSync(schema)(JSON.parse(String(row.value)));
}

export const hasEntry = (key: string) => savedEntry(key)?.value != null;
export const entryRemoved = (key: string) => savedEntry(key)?.value === null;

/** The entries under `prefix` that are there and readable: a damaged one hides only itself. */
export function entries<A>(
  prefix: string,
  schema: S.ConstraintDecoder<A>,
): { key: string; value: A }[] {
  if (!ownsAccountData()) return [];
  const read = S.decodeUnknownSync(schema);
  return accountDb()
    .prepare(
      "SELECT key, value FROM agent_entries WHERE key >= ? AND key < ? AND value IS NOT NULL",
    )
    .all(prefix, prefixEnd(prefix))
    .flatMap((row) => {
      const key = String(row.key);
      try {
        return [{ key, value: read(JSON.parse(String(row.value))) }];
      } catch {
        logger.warn("agent-sync", "a saved entry can't be read", { key });
        return [];
      }
    });
}

/** A refused session hides the copy for a reconnect. Only a different owner or sign-out erases it. */
export const selectAccountData = Effect.fnUntraced(function* (
  user: string | null,
  discard = false,
): Effect.fn.Return<void, Error> {
  if (discard) return yield* clearAccountData();
  if (!user) {
    resetSync();
    bindAccountEvents(state("user") ? ownId("copy") : undefined, false);
    return;
  }
  const owner = state("user");
  if (!owner) yield* evaluate(() => setState("user", user));
  else if (owner !== user) yield* clearAccountData(user);
  const copy = ownId("copy");
  yield* prepareOutbox(copy).pipe(
    Effect.catch((error) =>
      Effect.sync(() =>
        logger.failure("agent-sync", "Couldn't move queued credentials to the keychain", error, {
          phase: "sync",
        }),
      ),
    ),
  );
  bindAccountEvents(copy);
});

export const clearAccountData = Effect.fnUntraced(function* (
  next?: string,
): Effect.fn.Return<void, Error> {
  bindAccountEvents();
  resetSync();
  const db = accountDb();
  const secrets = new Map<string, null>();
  yield* evaluate(() =>
    transaction(db, () => {
      const owner = state("user");
      if (owner && !state("local-agents")) setState("local-agents", owner);
      setState("account-cleared", true);
      clearCatalog();
      for (const { key } of db
        .prepare(`
      SELECT key FROM agent_entries WHERE key GLOB 'secret/*'
      UNION SELECT key FROM agent_sync_state WHERE key GLOB 'secret/*'
    `)
        .all())
        secrets.set(String(key), null);
      db.exec(
        "DELETE FROM agent_entries; DELETE FROM agent_unconfirmed; DELETE FROM agent_outbox; DELETE FROM agent_outbox_groups;",
      );
      db.prepare(
        "DELETE FROM agent_sync_state WHERE key IN ('version', 'client', 'user', 'sent', 'copy') OR key GLOB 'secret/*'",
      ).run();
      if (next) setState("user", next);
    }),
  );
  yield* clearSecrets(secrets.keys());
});

const prepareOutbox = Effect.fnUntraced(function* (copy: string) {
  const { cycle } = coordinator();
  cycle.ready = false;
  const current = () => coordinator().cycle === cycle && state("copy") === copy;
  yield* withSecretWrite(protectInstalledChanges(accountDb(), current));
  if (current()) cycle.ready = true;
});

type Cycle = {
  ready: boolean;
  timer?: Fiber.Fiber<void>;
  due: number;
  running?: Fiber.Fiber<void>;
  again: boolean;
  failures: number;
  arrived: Set<string>;
};

const freshCycle = (): Cycle => ({
  ready: false,
  due: 0,
  again: false,
  failures: 0,
  arrived: new Set(),
});
const coordinator = backendCache(() => ({
  stopped: false,
  cycle: freshCycle(),
  readOutbox: undefined as ReadOutbox | undefined,
}));
const RETRY_MS = [2_000, 5_000, 15_000, 60_000];

export function openAccountSync(readOutbox?: ReadOutbox) {
  const host = coordinator();
  host.stopped = false;
  host.readOutbox = readOutbox;
  return () =>
    Effect.gen(function* () {
      host.stopped = true;
      const running = host.cycle.running;
      resetSync();
      if (running) yield* Fiber.await(running);
    });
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
      if (host.cycle === cycle) yield* syncAccountData();
    }),
  );
}

function sync(cycle: Cycle) {
  const user = getOtterUser();
  const current = () => coordinator().cycle === cycle && getOtterUser() === user;
  return Effect.gen(function* () {
    if (!user || !current()) return;
    if (state("user") !== user.id) yield* selectAccountData(user.id);
    if (current() && !cycle.ready) yield* prepareOutbox(ownId("copy"));
    const { readOutbox } = coordinator();
    if (readOutbox && current() && !state("client")) {
      yield* restoreAgentOutbox(user.id, readOutbox, current);
    }
    do {
      cycle.again = false;
      yield* exchange(() => current() && state("user") === user.id, announceChanges);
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
export const syncAccountData = Effect.fnUntraced(function* () {
  const host = coordinator();
  if (host.stopped || !getOtterUser()) return;
  const { cycle } = host;
  if (cycle.running) {
    cycle.again = true;
    yield* Fiber.await(cycle.running);
    return;
  }
  cycle.timer?.interruptUnsafe();
  cycle.timer = undefined;
  const job = yield* Effect.forkDetach(sync(cycle), { startImmediately: true });
  cycle.running = job;
  job.addObserver(() => {
    cycle.running = undefined;
    if (cycle.again && host.cycle === cycle) requestSync();
  });
  yield* Fiber.await(job);
});
