import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import * as Option from "effect/Option";
import * as Fiber from "effect/Fiber";
import {
  applyMutation,
  prefixEnd,
  secretKey,
  SELECTED_KEY,
  type AgentMutation,
} from "@otter/contracts/agent-sync";

import { undisturbed } from "../sql-client.ts";
export { hasTable, undisturbed } from "../sql-client.ts";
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
import { accountDb, ownId, setState, state } from "./account-store.ts";
import {
  commitSecrets,
  clearSecrets,
  withSecretWrite,
  saveRemoteSecrets,
  maskSecrets,
} from "./agent-secrets.ts";
export { accountDb } from "./account-store.ts";
export { readAgentSecret, commitSecrets } from "./agent-secrets.ts";
import { logger } from "../logger.ts";
import { getOtterUser, RelayError } from "./otter-account.ts";

export const CHATS_CHANGED = "chats:changed";

/** This device, for the settings that are its own and the chats that run on it. */
export const deviceId = ownId("device");

/** The id this device had before (its chats name it), kept. */
export const keepDeviceId = (id: string) => setState("device", id);

/** Before the first import finishes, only the original account may resume it after a restart. */
export const canImportLocalAgents = Effect.map(
  state("local-agents"),
  (owner) => owner === null || owner === getOtterUser()?.id,
);

export const canImportLocalPreferences = Effect.map(
  state("account-cleared"),
  (cleared) => !cleared,
);

export const finishLocalAgentImport = setState("local-agents", true);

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

const readKeys = S.decodeUnknownEffect(S.Array(S.Struct({ key: S.String })));
const readRows = S.decodeUnknownEffect(
  S.Array(S.Struct({ key: S.String, value: S.NullOr(S.String) })),
);

const reallyChangedKeys = Effect.fnUntraced(function* ({ before }: Touched) {
  if (!before.size) return [];
  const sql = yield* accountDb;
  const rows = yield* readRows(
    yield* sql`SELECT key, value FROM agent_entries
      WHERE key IN (SELECT value FROM json_each(${JSON.stringify([...before.keys()])}))`,
  );
  const now = new Map(rows.map(({ key, value }) => [key, value]));
  return [...before]
    .filter(([key, was]) => (now.get(key) ?? null) !== (was ?? null))
    .map(([key]) => key);
});

const CHAT_KINDS = new Set(["chat", "turn"]);
const AGENT_KINDS = new Set(["agent", "agent-device", "secret"]);

function idsOf(keys: string[], kinds: ReadonlySet<string>): Set<string> {
  const parts = keys.map((key) => key.split("/"));
  return new Set(parts.filter(([kind]) => kinds.has(kind!)).map(([, id]) => id!));
}

const announceChanges = Effect.fnUntraced(function* (
  touched: Touched,
  remote: boolean,
): Effect.fn.Return<void, Error> {
  const keys = yield* reallyChangedKeys(touched);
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
  const owner = yield* state("user");
  if (owner && owner !== user?.id) {
    if (options.current) return yield* Effect.fail(new Error("The Otter account changed."));
    return;
  }
  const current = options.current ?? (() => true);
  if (!current()) return yield* Effect.fail(new Error("The agent connection changed."));
  const sql = yield* accountDb;
  const touched = touching();
  const apply = Effect.fnUntraced(function* (queued: StoredMutation[]) {
    if (user && !owner) yield* setState("user", user.id);
    const local = yield* store(touched);
    for (const mutation of mutations) yield* applyMutation(local, mutation);
    const connections = yield* queueChanges(queued);
    yield* maskSecrets(touched.secrets.keys());
    return connections;
  });
  if (credentials.size) {
    yield* commitSecrets(credentials, current, apply, mutations);
    for (const [key, value] of credentials)
      if (touched.secrets.get(key) === value) touched.secrets.delete(key);
  } else yield* sql.withTransaction(apply(mutations));
  if (getOtterUser() !== user) return;
  if (touched.secrets.size)
    yield* withSecretWrite(
      Effect.gen(function* () {
        if (getOtterUser() === user) yield* announceChanges(touched, false);
      }),
    );
  else yield* announceChanges(touched, false);
  if (getOtterUser() === user) requestSync(delay);
}, undisturbed);

export const ownsAccountData = Effect.map(
  state("user"),
  (owner) => !owner || owner === getOtterUser()?.id,
);

/** Reads one entry of the copy (never a secret's value). */
const savedEntry = Effect.fnUntraced(function* (key: string) {
  if (!(yield* ownsAccountData)) return undefined;
  const sql = yield* accountDb;
  const [row] = yield* readRows(
    yield* sql`SELECT key, value FROM agent_entries WHERE key = ${key}`,
  );
  return row?.value;
});

/** Undefined when there never was one, null once it's removed. */
export const entry = Effect.fnUntraced(function* <A>(key: string, schema: S.ConstraintDecoder<A>) {
  const value = yield* savedEntry(key);
  return value == null ? value : yield* S.decodeUnknownEffect(S.fromJsonString(schema))(value);
});

export const hasEntry = (key: string) => Effect.map(savedEntry(key), (value) => value != null);
export const entryRemoved = (key: string) => Effect.map(savedEntry(key), (value) => value === null);

/** The entries under `prefix` that are there and readable: a damaged one hides only itself. */
export const entries = Effect.fnUntraced(function* <A>(
  prefix: string,
  schema: S.ConstraintDecoder<A>,
) {
  if (!(yield* ownsAccountData)) return [];
  const sql = yield* accountDb;
  const rows = yield* readRows(
    yield* sql`SELECT key, value FROM agent_entries
      WHERE key >= ${prefix} AND key < ${prefixEnd(prefix)} AND value IS NOT NULL`,
  );
  const read = S.decodeUnknownOption(S.fromJsonString(schema));
  return rows.flatMap(({ key, value }) => {
    const found = read(value);
    if (Option.isSome(found)) return [{ key, value: found.value }];
    logger.warn("agent-sync", "a saved entry can't be read", { key });
    return [];
  });
});

/** A refused session hides the copy for a reconnect. Only a different owner or sign-out erases it. */
export const selectAccountData = Effect.fnUntraced(function* (
  user: string | null,
  discard = false,
): Effect.fn.Return<void, Error> {
  if (discard) return yield* clearAccountData(undefined);
  if (!user) {
    resetSync();
    bindAccountEvents((yield* state("user")) ? yield* ownId("copy") : undefined, false);
    return;
  }
  const owner = yield* state("user");
  if (!owner) yield* setState("user", user);
  else if (owner !== user) yield* clearAccountData(user);
  const copy = yield* ownId("copy");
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
}, undisturbed);

export const clearAccountData = Effect.fnUntraced(function* (
  next: string | undefined,
): Effect.fn.Return<void, Error> {
  bindAccountEvents();
  resetSync();
  const sql = yield* accountDb;
  const secrets = new Map<string, null>();
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const owner = yield* state("user");
      if (owner && !(yield* state("local-agents"))) yield* setState("local-agents", owner);
      yield* setState("account-cleared", true);
      yield* clearCatalog;
      const kept = yield* readKeys(
        yield* sql`
        SELECT key FROM agent_entries WHERE key GLOB 'secret/*'
        UNION SELECT key FROM agent_sync_state WHERE key GLOB 'secret/*'
      `,
      );
      for (const { key } of kept) secrets.set(key, null);
      yield* sql`DELETE FROM agent_entries`;
      yield* sql`DELETE FROM agent_unconfirmed`;
      yield* sql`DELETE FROM agent_outbox`;
      yield* sql`DELETE FROM agent_outbox_groups`;
      yield* sql`DELETE FROM agent_sync_state
        WHERE key IN ('version', 'client', 'user', 'sent', 'copy') OR key GLOB 'secret/*'`;
      if (next) yield* setState("user", next);
    }),
  );
  yield* clearSecrets(secrets.keys());
}, undisturbed);

const prepareOutbox = Effect.fnUntraced(function* (copy: string) {
  const { cycle } = coordinator();
  cycle.ready = false;
  const current = Effect.map(
    state("copy"),
    (kept) => coordinator().cycle === cycle && kept === copy,
  );
  yield* withSecretWrite(protectInstalledChanges(current));
  if (yield* current) cycle.ready = true;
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
    if ((yield* state("user")) !== user.id) yield* selectAccountData(user.id);
    if (current() && !cycle.ready) yield* prepareOutbox(yield* ownId("copy"));
    const { readOutbox } = coordinator();
    if (readOutbox && current() && !(yield* state("client"))) {
      yield* restoreAgentOutbox(user.id, readOutbox, current);
    }
    do {
      cycle.again = false;
      yield* exchange(
        Effect.map(state("user"), (owner) => current() && owner === user.id),
        announceChanges,
      );
      if (!current()) return;
    } while (cycle.again);
    cycle.failures = 0;
    const kinds = cycle.arrived;
    cycle.arrived = new Set();
    synced.notify(kinds);
  }).pipe(
    undisturbed,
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
