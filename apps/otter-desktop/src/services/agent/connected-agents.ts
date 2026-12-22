import * as Fiber from "effect/Fiber";
import { attempt } from "@otter/shared/effects";
import { z } from "zod";
import * as Effect from "effect/Effect";
import {
  agentTokenHash,
  newAgentToken,
  type AgentAccess,
  type ConnectedAgent,
} from "@otter/contracts/agent-tokens";
import { backendCache, localState, type ToolCaller } from "@otter/core";

import { deviceFiles } from "./local.ts";

const storedAgent = z.looseObject({
  id: z.string(),
  name: z.string(),
  hash: z.string(),
  access: z.enum(["read-only", "safe", "full-access"]),
  createdAt: z.number(),
  lastUsedAt: z.number().nullable().catch(null),
});
type StoredAgent = z.infer<typeof storedAgent>;
type Caller = ToolCaller & { readonly signal: AbortSignal };
type Grant = { caller: Caller; access: AgentAccess; controller: AbortController };

const REVOKED = "That agent's token was revoked.";
const connections = backendCache(() => ({
  byHash: new Map<string, StoredAgent>(),
  callers: new Map<string, Grant>(),
  writes: new Set<Fiber.Fiber<void, Error>>(),
}));

function readAgents(records: unknown[]) {
  const known: StoredAgent[] = [];
  const unknown: unknown[] = [];
  for (const record of records) {
    const parsed = storedAgent.safeParse(record);
    if (parsed.success) known.push(parsed.data);
    else unknown.push(record);
  }
  return { known, unknown };
}

const stored = localState<unknown[]>(
  "connected-agents.json",
  (agents) => z.array(z.unknown()).parse(agents ?? []),
  (agents) => {
    const state = connections();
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

const change = Effect.fnUntraced(function* (edit: (agents: StoredAgent[]) => StoredAgent[]) {
  const { writes } = connections();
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
  yield* Fiber.join(write);
});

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
  const { callers } = connections();
  const { token, hash } = yield* attempt(() => newAgentToken("otter_mac_"));
  if (connections().callers !== callers)
    return yield* Effect.fail(new Error("The agent service has closed."));
  yield* change((agents) => [
    { id: crypto.randomUUID(), name, access, createdAt: Date.now(), lastUsedAt: null, hash },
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
  const { callers } = connections();
  const hash = yield* attempt(() => agentTokenHash(token));
  if (connections().callers !== callers) return null;
  yield* stored.read;
  const state = connections();
  if (state.callers !== callers) return null;
  const agent = state.byHash.get(hash);
  if (!agent) return null;

  // Update at most once a minute, without restoring a revoked token or overwriting newer access.
  const now = Date.now();
  if (now - (agent.lastUsedAt ?? 0) > 60_000) {
    yield* Effect.forkDetach(
      change((agents) => {
        const current = agents.find((a) => a.hash === hash);
        if (!current || now - (current.lastUsedAt ?? 0) <= 60_000) return agents;
        return agents.map((a) => (a === current ? { ...a, lastUsedAt: now } : a));
      }).pipe(Effect.ignore),
      { startImmediately: true },
    );
  }

  const existing = callers.get(hash);
  if (existing) return existing.caller;
  const access = () => {
    if (connections().callers !== callers || grant.controller.signal.aborted)
      throw new Error(REVOKED);
    return grant.access;
  };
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
  const state = connections();
  const { callers } = state;
  state.callers = new Map();
  for (const grant of callers.values()) grant.controller.abort();
  callers.clear();
  yield* Fiber.awaitAll([...state.writes]);
});
