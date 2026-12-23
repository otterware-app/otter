import * as Clock from "effect/Clock";
import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import * as Option from "effect/Option";
import * as Fiber from "effect/Fiber";
import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import {
  agentTokenHash,
  newAgentToken,
  type AgentAccess,
  type ConnectedAgent,
} from "@otter/contracts/agent-tokens";
import { backendState, bindCallback, localState, type ToolCaller } from "@otter/core";

import { deviceFiles } from "./local.ts";

const storedAgent = S.StructWithRest(
  S.Struct({
    id: S.String,
    name: S.String,
    hash: S.String,
    access: S.Literals(["read-only", "safe", "full-access"]),
    createdAt: S.Finite,
    lastUsedAt: S.NullOr(S.Finite).pipe(
      S.withDecodingDefault(Effect.succeed(null)),
      S.catchDecoding(() => Effect.succeed(Option.some(null))),
    ),
  }),
  [S.Record(recordKey, S.Unknown)],
);
const readAgent = S.decodeUnknownResult(storedAgent);
const readList = S.decodeUnknownSync(S.mutable(S.Array(S.Unknown)));
type StoredAgent = typeof storedAgent.Type;
type Caller = ToolCaller & { readonly signal: AbortSignal };
type Grant = { caller: Caller; access: AgentAccess; controller: AbortController };

const REVOKED = "That agent's token was revoked.";
const connections = backendState(() => ({
  byHash: new Map<string, StoredAgent>(),
  callers: new Map<string, Grant>(),
  writes: new Set<Fiber.Fiber<void, Error>>(),
}));

function readAgents(records: unknown[]) {
  const known: StoredAgent[] = [];
  const unknown: unknown[] = [];
  for (const record of records) {
    const parsed = readAgent(record);
    if (parsed._tag === "Success") known.push(parsed.success);
    else unknown.push(record);
  }
  return { known, unknown };
}

const stored = localState<unknown[]>(
  "connected-agents.json",
  (agents) => readList(agents ?? []),
  (agents) => {
    const state = connections.current();
    state.byHash = new Map(readAgents(agents).known.map((agent) => [agent.hash, agent]));
    for (const [hash, grant] of state.callers) {
      const current = state.byHash.get(hash);
      if (!current) {
        state.callers.delete(hash);
        grant.controller.abort();
      } else if (current.access !== grant.access) {
        // Keep the caller's write queue, but stop work admitted under the old permissions.
        const earlier = grant.controller;
        grant.access = current.access;
        grant.controller = new AbortController();
        earlier.abort();
      }
    }
  },
);

type Edit = (agents: StoredAgent[]) => StoredAgent[];

const writeAgents = Effect.fnUntraced(function* (edit: Edit) {
  const { writes } = yield* connections;
  const write = yield* Effect.forkDetach(
    stored.modify((records) => {
      const { known, unknown } = readAgents(records);
      const next = edit(known);
      return [undefined, next === known ? records : [...next, ...unknown]];
    }),
    { startImmediately: true },
  );
  writes.add(write);
  write.addObserver(() => writes.delete(write));
  return write;
});

const change = (edit: Edit) => Effect.flatMap(writeAgents(edit), Fiber.join);

export const listAgents = Effect.gen(function* () {
  return readAgents(yield* stored.read).known.map(
    ({ id, name, access, createdAt, lastUsedAt }): ConnectedAgent => ({
      id,
      name,
      access,
      createdAt,
      lastUsedAt,
    }),
  );
});

export const addAgent = Effect.fnUntraced(function* (name: string, access: AgentAccess) {
  const { callers } = yield* connections;
  const { token, hash } = yield* attempt(() => newAgentToken("otter_mac_"));
  if ((yield* connections).callers !== callers)
    return yield* Effect.fail(new Error("The agent service has closed."));
  const createdAt = yield* Clock.currentTimeMillis;
  yield* change((agents) => [
    { id: crypto.randomUUID(), name, access, createdAt, lastUsedAt: null, hash },
    ...agents,
  ]);
  return token;
});

export function setAgentAccess(id: string, access: AgentAccess) {
  return change((agents) => {
    const current = agents.find((a) => a.id === id);
    if (!current) throw new Error(REVOKED);
    if (current.access === access) return agents;
    return agents.map((a) => (a === current ? { ...a, access } : a));
  });
}

export function removeAgent(id: string) {
  return change((agents) => agents.filter((a) => a.id !== id));
}

export const agentCaller = Effect.fnUntraced(function* (token: string) {
  const { callers } = yield* connections;
  const hash = yield* attempt(() => agentTokenHash(token));
  if ((yield* connections).callers !== callers) return null;
  yield* stored.read;
  const state = yield* connections;
  if (state.callers !== callers) return null;
  const agent = state.byHash.get(hash);
  if (!agent) return null;

  // Update at most once a minute, without restoring a revoked token or overwriting newer access.
  const now = yield* Clock.currentTimeMillis;
  if (agent.lastUsedAt === null || now - agent.lastUsedAt > 60_000) {
    yield* writeAgents((agents) => {
      const current = agents.find((a) => a.hash === hash);
      if (!current || (current.lastUsedAt !== null && now - current.lastUsedAt <= 60_000))
        return agents;
      return agents.map((a) => (a === current ? { ...a, lastUsedAt: now } : a));
    });
  }

  const existing = callers.get(hash);
  if (existing) return existing.caller;
  const access = bindCallback(() => {
    if (connections.current().callers !== callers || grant.controller.signal.aborted)
      throw new Error(REVOKED);
    return grant.access;
  });
  const grant: Grant = {
    access: agent.access,
    controller: new AbortController(),
    caller: {
      get signal() {
        return grant.controller.signal;
      },
      mode() {
        access();
        return "full-access";
      },
      access,
      turn: () => null,
      files: deviceFiles,
    },
  };
  callers.set(hash, grant);
  return grant.caller;
});

export const closeAgentCallers = Effect.gen(function* () {
  const state = yield* connections;
  const { callers } = state;
  state.callers = new Map();
  for (const grant of callers.values()) grant.controller.abort();
  callers.clear();
  yield* Fiber.awaitAll([...state.writes]);
});
