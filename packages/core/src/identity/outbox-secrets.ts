import type { AgentMutation } from "@otter/contracts/agent-sync";
import { logger } from "../runtime/logger.ts";
import { platform, type SqlDatabase } from "../runtime/platform.ts";
import { setState, state, transaction } from "./account-store.ts";

type Protected = {
  op: "secret.set";
  agent: string;
  name: string;
  secretRef: string;
  bytes: number;
};
export type StoredMutation = AgentMutation | Protected;

const PREFIX = "outbox-secret:";

// The relay may already have applied this id. Retain the exact version, even if
// the agent is reconnected before the acknowledgement arrives.
export async function protectChanges(mutations: AgentMutation[], current: () => boolean) {
  const stored: StoredMutation[] = [];
  for (const change of mutations) {
    if (change.op !== "secret.set" || change.value === null) {
      stored.push(change);
      continue;
    }
    if (!current()) throw new Error("The Otter account changed.");
    const secretRef = PREFIX + crypto.randomUUID();
    const { op, agent, name } = change;
    setState(secretRef, { agent, name, copy: state("copy") });
    await platform().secrets.set(secretRef, change.value);
    const bytes = new TextEncoder().encode(JSON.stringify(change)).byteLength;
    stored.push({ op, agent, name, secretRef, bytes });
  }
  return stored;
}

export async function openChange(change: StoredMutation): Promise<AgentMutation> {
  if (!("secretRef" in change)) return change;
  const { op, agent, name, secretRef } = change;
  const binding = state<{ agent: string; name: string; copy: string }>(secretRef);
  if (
    !secretRef.startsWith(PREFIX) ||
    binding?.agent !== agent ||
    binding.name !== name ||
    binding.copy !== state("copy")
  )
    throw new Error("This queued credential belongs to another connection.");
  const value = await platform().secrets.get(secretRef);
  if (value === null) throw new Error("A queued credential is unavailable.");
  return { op, agent, name, value };
}

// Reserve the reference before touching the keychain. A crash on either side
// of the SQLite commit then leaves an identifiable orphan for the next cleanup.
export async function clearUnusedSecrets(db: SqlDatabase) {
  const refs = db
    .prepare("SELECT key FROM agent_sync_state WHERE key GLOB 'outbox-secret:*'")
    .all();
  if (!refs.length) return;
  const active = new Set(
    db
      .prepare(`
    SELECT json_extract(mutation, '$.secretRef') AS ref FROM agent_outbox
    WHERE json_type(mutation, '$.secretRef') = 'text'
  `)
      .all()
      .map((row) => row.ref),
  );
  for (const { key } of refs) {
    if (active.has(key)) continue;
    try {
      await platform().secrets.delete(String(key));
      db.prepare("DELETE FROM agent_sync_state WHERE key = ?").run(String(key));
    } catch (error) {
      logger.failure("agent-sync", "Couldn't clear a queued credential", error, { phase: "sync" });
    }
  }
}

// Older clients stored secret.set in the same form they sent it. Preserve the
// mutation id and the relay's deduplication watermark on upgrade.
export async function protectInstalledChanges(db: SqlDatabase, current: () => boolean) {
  const rows = db
    .prepare(`
    SELECT id, mutation FROM agent_outbox
    WHERE json_extract(mutation, '$.op') = 'secret.set'
      AND json_type(mutation, '$.value') = 'text'
  `)
    .all();
  try {
    if (!rows.length) return;
    const queued = rows.map((row) => JSON.parse(String(row.mutation)) as AgentMutation);
    const stored = await protectChanges(queued, current);
    if (!current()) return;
    transaction(db, () => {
      const update = db.prepare(
        "UPDATE agent_outbox SET mutation = ? WHERE id = ? AND mutation = ?",
      );
      rows.forEach((row, i) =>
        update.run(JSON.stringify(stored[i]), Number(row.id), String(row.mutation)),
      );
    });
  } finally {
    await clearUnusedSecrets(db);
  }
}
