import * as S from "effect/Schema";
import {
  agentKey,
  applyMutation,
  prefixEnd,
  secretKey,
  type AgentChange,
  type AgentRecord,
  type AgentStore,
  type TurnRecord,
} from "@otter/contracts/agent-sync";
import type { ChatTurn } from "@otter/contracts/chats";
import { registeredAgents } from "../extensions.ts";
import type { SqlDatabase } from "../platform.ts";
import { ownId, transaction } from "./account-store.ts";
import { maskSecrets } from "./agent-secrets.ts";
import { acknowledge, storedMutation } from "./outbox.ts";

/** What a change touched: each entry as it was before (to tell what really changed), and secrets to write. */
export type Touched = {
  before: Map<string, string | null | undefined>;
  secrets: Map<string, string | null>;
};

export const touching = (): Touched => ({ before: new Map(), secrets: new Map() });

/** What a message says: a reply's text is in its items, between its steps. */
const messageText = (turn: ChatTurn) =>
  [turn.text, ...(turn.items ?? []).map((item) => (item.kind === "text" ? item.text : ""))]
    .filter(Boolean)
    .join("\n\n");

const segments = (key: string) => key.split("/");

export function store(db: SqlDatabase, touched: Touched): AgentStore {
  const keysIn = (prefix: string) =>
    db
      .prepare("SELECT key FROM agent_entries WHERE key >= ? AND key < ?")
      .all(prefix, prefixEnd(prefix))
      .map((row) => String(row.key));
  const put = db.prepare(
    `INSERT INTO agent_entries (key, value, chat, position, role, text, updated)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, chat = excluded.chat,
       position = excluded.position, role = excluded.role, text = excluded.text,
       updated = excluded.updated`,
  );
  const read = db.prepare("SELECT value FROM agent_entries WHERE key = ?");
  const raw = (key: string) => {
    const row = read.get(key);
    return row ? (row.value === null ? null : String(row.value)) : undefined;
  };
  const touch = (key: string) => {
    if (!touched.before.has(key)) touched.before.set(key, raw(key));
  };
  return {
    get(key) {
      const value = raw(key);
      return value == null ? value : JSON.parse(value);
    },
    set(key, value) {
      const [kind, id] = segments(key);
      if (kind === "agent" && value === null) {
        // Device-only pairings have no synced secret entry, even on a remote removal.
        const prefix = `secret/${id}/`;
        for (const row of db
          .prepare("SELECT key FROM agent_sync_state WHERE key >= ? AND key < ?")
          .all(prefix, prefixEnd(prefix)))
          touched.secrets.set(String(row.key), null);
      }
      if (kind === "secret") {
        touched.secrets.set(key, typeof value === "string" ? value : null);
        // The secret itself goes to the platform's secrets: the copy only knows there is one.
        value = value === null ? null : true;
      }
      const json = value === null ? null : JSON.stringify(value);
      if (raw(key) === json) return;
      touch(key);
      const turn = kind === "turn" ? (value as TurnRecord | null) : null;
      put.run(
        key,
        json,
        kind === "turn" ? id! : null,
        turn?.position ?? null,
        turn?.turn.role ?? null,
        turn ? messageText(turn.turn) : null,
        kind === "chat" ? ((value as { updatedAt?: number } | null)?.updatedAt ?? null) : null,
      );
    },
    turnKeys: (chat) =>
      db
        .prepare("SELECT key FROM agent_entries WHERE chat = ?")
        .all(chat)
        .map((row) => String(row.key)),
    removeTurns(chat) {
      for (const row of db.prepare("SELECT key FROM agent_entries WHERE chat = ?").all(chat))
        touch(String(row.key));
      db.prepare("DELETE FROM agent_entries WHERE chat = ?").run(chat);
    },
    deviceKeys: (agent) => keysIn(`agent-device/${agent}/`),
    secretKeys: (agent) => keysIn(`secret/${agent}/`),
  };
}

// A new remote address must never inherit a device pairing or an older shared key.
// Compare the final merged settings, after pending edits have been replayed.
function retireOldCredentials(local: AgentStore, touched: Touched, retained: Set<string>) {
  for (const [key, before] of touched.before) {
    if (!before) continue;
    const [kind, id, device] = segments(key);
    if (!id || (kind !== "agent" && !(kind === "agent-device" && device === ownId("device"))))
      continue;
    const agent = local.get(agentKey(id)) as AgentRecord | null;
    const type = agent && registeredAgents("all").get(agent.kind);
    if (!type?.restartFields?.length) continue;
    const settings = (row: unknown) =>
      (kind === "agent" ? (row as AgentRecord).settings : row) as Record<string, unknown> | null;
    const was = settings(JSON.parse(before));
    const now = settings(local.get(key));
    if (!type.restartFields.some((field) => was?.[field] !== now?.[field])) continue;
    for (const name of type.secrets ?? []) {
      const secret = secretKey(id, name);
      if (!touched.secrets.has(secret) && !retained.has(secret)) touched.secrets.set(secret, null);
    }
  }
}

// A rejected edit requires a full download. Keep serving the local copy until
// the last page proves which keys never reached the relay, even across restarts.
function reconcile(db: SqlDatabase, local: AgentStore, changes: AgentChange[], complete: boolean) {
  if (!db.prepare("SELECT 1 FROM agent_unconfirmed LIMIT 1").get()) return;
  const confirm = db.prepare("DELETE FROM agent_unconfirmed WHERE key = ?");
  for (const { key } of changes) confirm.run(key);
  if (!complete) return;
  for (const { key } of db.prepare("SELECT key FROM agent_unconfirmed").all())
    local.set(String(key), null);
  db.exec(`DELETE FROM agent_entries WHERE key IN (SELECT key FROM agent_unconfirmed);
    DELETE FROM agent_unconfirmed;`);
}
const readStoredMutation = S.decodeUnknownSync(storedMutation);

export function applyPage(
  db: SqlDatabase,
  changes: AgentChange[],
  through: number,
  complete: boolean,
) {
  const touched = touching();
  transaction(db, () => {
    acknowledge(db, through);
    const local = store(db, touched);
    for (const change of changes) {
      local.set(change.key, change.value);
      if (change.value === null && change.key.startsWith("chat/"))
        local.removeTurns(segments(change.key)[1]!);
    }
    reconcile(db, local, changes, complete);
    const retained = new Set<string>();
    for (const row of db.prepare("SELECT mutation FROM agent_outbox ORDER BY id").all()) {
      const queued = readStoredMutation(JSON.parse(String(row.mutation)));
      if (!("secretRef" in queued)) applyMutation(local, queued);
      else if (local.get(agentKey(queued.agent))) {
        // Already committed to this device. A relay echo must not replace the newer key.
        const key = secretKey(queued.agent, queued.name);
        local.set(key, true);
        retained.add(key);
        touched.secrets.delete(key);
      }
    }
    retireOldCredentials(local, touched, retained);
    maskSecrets(touched.secrets.keys());
  });
  return touched;
}
