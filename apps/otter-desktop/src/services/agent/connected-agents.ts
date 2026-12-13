import * as Effect from "effect/Effect";
import {
  agentTokenHash,
  newAgentToken,
  type AgentAccess,
  type ConnectedAgent,
} from "@otter/contracts/agent-tokens";
import { backendCache, localState, type ToolCaller } from "@otter/core";

import { deviceFiles } from "./local.ts";

type StoredAgent = ConnectedAgent & { hash: string };
type Caller = ToolCaller & { readonly signal: AbortSignal };
type Grant = { caller: Caller; access: AgentAccess; controller: AbortController };

const REVOKED = "That agent's token was revoked.";
const connections = backendCache(() => ({
  byHash: new Map<string, StoredAgent>(),
  callers: new Map<string, Grant>(),
  writes: new Set<Promise<void>>(),
}));

const stored = localState<StoredAgent[]>(
  "connected-agents.json",
  (agents) => agents ?? [],
  (agents) => {
    const state = connections();
    state.byHash = new Map(agents.map((agent) => [agent.hash, agent]));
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

function change(edit: (agents: StoredAgent[]) => StoredAgent[]): Promise<void> {
  const { writes } = connections();
  const write = Effect.runPromise(stored.modify((agents) => [undefined, edit(agents)]));
  writes.add(write);
  return write.finally(() => writes.delete(write));
}

export async function listAgents(): Promise<ConnectedAgent[]> {
  return (await Effect.runPromise(stored.read)).map(({ hash: _hash, ...agent }) => agent);
}

export async function addAgent(name: string, access: AgentAccess): Promise<string> {
  const { callers } = connections();
  const { token, hash } = await newAgentToken("otter_mac_");
  if (connections().callers !== callers) throw new Error("The agent service has closed.");
  await change((agents) => [
    { id: crypto.randomUUID(), name, access, createdAt: Date.now(), lastUsedAt: null, hash },
    ...agents,
  ]);
  return token;
}

export function setAgentAccess(id: string, access: AgentAccess): Promise<void> {
  return change((agents) => {
    const current = agents.find((a) => a.id === id);
    if (!current) throw new Error(REVOKED);
    if (current.access === access) return agents;
    return agents.map((a) => (a === current ? { ...a, access } : a));
  });
}

export function removeAgent(id: string): Promise<void> {
  return change((agents) => agents.filter((a) => a.id !== id));
}

export async function agentCaller(token: string): Promise<Caller | null> {
  const { callers } = connections();
  const hash = await agentTokenHash(token);
  if (connections().callers !== callers) return null;
  await Effect.runPromise(stored.read);
  const state = connections();
  if (state.callers !== callers) return null;
  const agent = state.byHash.get(hash);
  if (!agent) return null;

  // Update at most once a minute, without restoring a revoked token or overwriting newer access.
  const now = Date.now();
  if (now - (agent.lastUsedAt ?? 0) > 60_000) {
    void change((agents) => {
      const current = agents.find((a) => a.hash === hash);
      if (!current || now - (current.lastUsedAt ?? 0) <= 60_000) return agents;
      return agents.map((a) => (a === current ? { ...a, lastUsedAt: now } : a));
    }).catch(() => {});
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
}

export async function closeAgentCallers(): Promise<void> {
  const state = connections();
  const { callers } = state;
  state.callers = new Map();
  for (const grant of callers.values()) grant.controller.abort();
  callers.clear();
  await Promise.allSettled(state.writes);
}
