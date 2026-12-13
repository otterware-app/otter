/**
 * Where this device kept agents and chats before the account kept them (agents.json, the `chats`
 * and `chat_turns` tables, the secrets that were its own): sent to the account once, whole. A chat
 * the account has newer keeps its own fields and takes the turns only this device had.
 */

import type { AgentMutation } from "@otter/contracts/agent-sync";
import type { Chat, ChatTurn } from "@otter/contracts/chats";

import { utf8Decode } from "@otter/shared/bytes";
import { captureBackend } from "@otter/runtime/cache";
import { registeredAgents } from "@otter/runtime/extensions";
import { logger } from "@otter/runtime/logger";
import { platform } from "@otter/runtime/platform";
import {
  accountDb,
  canImportLocalAgents,
  deviceId,
  finishLocalAgentImport,
  keepDeviceId,
  mutate,
  ownsAccountData,
  transaction,
} from "@otter/runtime/identity/account-sync";
import { getOtterUser } from "@otter/runtime/identity/otter-account";
import type { AgentEntry } from "@otter/contracts/agent-provider";

const AGENTS_FILE = "agents.json";

const hasTable = (name: string) =>
  accountDb().prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !==
  undefined;

async function agentMutations(
  stored: { selected?: unknown; agents?: unknown; removed?: unknown },
  current: () => boolean,
): Promise<AgentMutation[]> {
  const device = deviceId();
  const mutations: AgentMutation[] = [];
  const agents = (Array.isArray(stored.agents) ? stored.agents : []) as Partial<AgentEntry>[];
  for (const [addedAt, agent] of agents.entries()) {
    if (typeof agent?.id !== "string" || typeof agent.kind !== "string") continue;
    if (typeof agent.name !== "string" || !agent.name) continue;
    const type = registeredAgents("all").get(agent.kind);
    const own = (type?.deviceFields ?? []) as readonly string[];
    const settings = Object.entries((agent.settings ?? {}) as Record<string, unknown>);
    mutations.push({
      op: "agent.set",
      id: agent.id,
      kind: agent.kind,
      name: agent.name,
      ...(agent.avatar && { avatar: agent.avatar }),
      settings: Object.fromEntries(settings.filter(([key]) => !own.includes(key))),
      addedAt,
    });
    const mine = Object.fromEntries(settings.filter(([key]) => own.includes(key)));
    if (Object.keys(mine).length > 0)
      mutations.push({ op: "agent.device", id: agent.id, device, settings: mine });
    for (const name of type?.secrets ?? []) {
      if (type?.deviceSecrets?.includes(name)) continue;
      const value = await platform()
        .secrets.get(`agent:${agent.id}:${name}`)
        .catch(() => null);
      if (!current()) return [];
      if (value) mutations.push({ op: "secret.set", agent: agent.id, name, value });
    }
  }
  for (const id of Array.isArray(stored.removed) ? stored.removed : [])
    if (typeof id === "string") mutations.push({ op: "agent.remove", id });
  if (typeof stored.selected === "string") mutations.push({ op: "select", id: stored.selected });
  return mutations;
}

function chatMutations(): AgentMutation[] {
  if (!hasTable("chats") || !hasTable("chat_turns")) return [];
  const db = accountDb();
  const mutations: AgentMutation[] = [];
  for (const row of db.prepare("SELECT id, chat FROM chats").all()) {
    const id = String(row.id);
    const chat = JSON.parse(String(row.chat)) as Omit<Chat, "turns">;
    const turns = db
      .prepare("SELECT turn FROM chat_turns WHERE chatId = ? ORDER BY position")
      .all(id)
      .map((t) => JSON.parse(String(t.turn)) as ChatTurn);
    mutations.push({ op: "chat.set", chat, ifNewer: true });
    mutations.push({
      op: "turns",
      chat: id,
      put: turns,
      order: turns.map((t) => t.id),
      imported: true,
    });
  }
  return mutations;
}

export async function importLocalAgentData(signal?: AbortSignal): Promise<void> {
  const active = captureBackend();
  const owner = getOtterUser();
  const current = () => !signal?.aborted && active() && owner === getOtterUser();
  if (!current() || !ownsAccountData() || !canImportLocalAgents()) return;
  const db = accountDb();
  const file = await platform().files.read(AGENTS_FILE);
  if (!current()) return;
  if (!file && !hasTable("chats")) return finishLocalAgentImport();
  const stored = file && (JSON.parse(utf8Decode(file)) as Record<string, unknown>);
  if (hasTable("chat_state")) {
    const saved = db.prepare("SELECT value FROM chat_state WHERE key = 'device'").get();
    const id = saved && (JSON.parse(String(saved.value)) as { id?: unknown }).id;
    if (typeof id === "string") keepDeviceId(id);
  }
  const agents = stored ? await agentMutations(stored, current) : [];
  if (!current()) return;
  const mutations = [...agents, ...chatMutations()];
  logger.info("agent-sync", "Sending this device's agents and chats to the account", {
    mutations: mutations.length,
  });
  await mutate(mutations);
  if (!current()) return;
  transaction(db, () =>
    db.exec(
      "DROP TABLE IF EXISTS chat_turns; DROP TABLE IF EXISTS chats; DROP TABLE IF EXISTS chat_state;",
    ),
  );
  await platform().files.remove(AGENTS_FILE);
  if (current()) finishLocalAgentImport();
}
