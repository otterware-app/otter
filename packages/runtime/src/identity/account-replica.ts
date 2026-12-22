import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";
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
import { accountDb, ownId } from "./account-store.ts";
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

const readKeys = S.decodeUnknownEffect(S.Array(S.Struct({ key: S.String })));
const readValues = S.decodeUnknownEffect(S.Array(S.Struct({ value: S.NullOr(S.String) })));
const readEntries = S.decodeUnknownEffect(
  S.Array(S.Struct({ key: S.String, value: S.NullOr(S.String) })),
);
const readTurns = S.decodeUnknownEffect(
  S.Array(S.Struct({ value: S.NullOr(S.fromJsonString(S.Unknown)) })),
);
const readJson = S.decodeUnknownEffect(S.fromJsonString(S.Unknown));

export const store = Effect.fnUntraced(function* (touched: Touched) {
  const sql = yield* accountDb;
  const keys = (rows: Effect.Effect<readonly object[], SqlError>) =>
    Effect.map(Effect.flatMap(rows, readKeys), (found) => found.map(({ key }) => key));
  const keysIn = (prefix: string) =>
    keys(sql`SELECT key FROM agent_entries WHERE key >= ${prefix} AND key < ${prefixEnd(prefix)}`);
  /** Undefined when there never was one, null once it's removed. */
  const raw = Effect.fnUntraced(function* (key: string) {
    const [row] = yield* readValues(yield* sql`SELECT value FROM agent_entries WHERE key = ${key}`);
    return row?.value;
  });
  const touch = Effect.fnUntraced(function* (key: string) {
    if (!touched.before.has(key)) touched.before.set(key, yield* raw(key));
  });
  const local: AgentStore<SqlError | S.SchemaError> = {
    get: Effect.fnUntraced(function* (key) {
      const value = yield* raw(key);
      return value == null ? value : yield* readJson(value);
    }),
    set: Effect.fnUntraced(function* (key, value) {
      const [kind, id] = segments(key);
      if (kind === "agent" && value === null) {
        // Device-only pairings have no synced secret entry, even on a remote removal.
        const prefix = `secret/${id}/`;
        const paired = yield* keys(
          sql`SELECT key FROM agent_sync_state WHERE key >= ${prefix} AND key < ${prefixEnd(prefix)}`,
        );
        for (const secret of paired) touched.secrets.set(secret, null);
      }
      if (kind === "secret") {
        touched.secrets.set(key, typeof value === "string" ? value : null);
        // The secret itself goes to the platform's secrets: the copy only knows there is one.
        value = value === null ? null : true;
      }
      const json = value === null ? null : JSON.stringify(value);
      if ((yield* raw(key)) === json) return;
      yield* touch(key);
      const turn = kind === "turn" ? (value as TurnRecord | null) : null;
      const row = {
        key,
        value: json,
        chat: kind === "turn" ? id! : null,
        position: turn?.position ?? null,
        role: turn?.turn.role ?? null,
        text: turn ? messageText(turn.turn) : null,
        updated:
          kind === "chat" ? ((value as { updatedAt?: number } | null)?.updatedAt ?? null) : null,
      };
      yield* sql`INSERT INTO agent_entries ${sql.insert(row)}
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, chat = excluded.chat,
          position = excluded.position, role = excluded.role, text = excluded.text,
          updated = excluded.updated`;
    }),
    turns: Effect.fnUntraced(function* (chat) {
      const rows = yield* readTurns(
        yield* sql`SELECT value FROM agent_entries WHERE chat = ${chat}`,
      );
      return rows.map(({ value }) => value);
    }),
    removeTurns: Effect.fnUntraced(function* (chat) {
      const rows = yield* readEntries(
        yield* sql`SELECT key, value FROM agent_entries WHERE chat = ${chat}`,
      );
      for (const { key, value } of rows)
        if (!touched.before.has(key)) touched.before.set(key, value);
      yield* sql`DELETE FROM agent_entries WHERE chat = ${chat}`;
    }),
    deviceKeys: (agent) => keysIn(`agent-device/${agent}/`),
    secretKeys: (agent) => keysIn(`secret/${agent}/`),
  };
  return local;
});
type LocalStore = Effect.Success<ReturnType<typeof store>>;

// A new remote address must never inherit a device pairing or an older shared key.
// Compare the final merged settings, after pending edits have been replayed.
const retireOldCredentials = Effect.fnUntraced(function* (
  local: LocalStore,
  touched: Touched,
  retained: Set<string>,
) {
  const device = yield* ownId("device");
  for (const [key, before] of touched.before) {
    if (!before) continue;
    const [kind, id, owner] = segments(key);
    if (!id || (kind !== "agent" && !(kind === "agent-device" && owner === device))) continue;
    const agent = (yield* local.get(agentKey(id))) as AgentRecord | null;
    const type = agent && registeredAgents("all").get(agent.kind);
    if (!type?.restartFields?.length) continue;
    const settings = (row: unknown) =>
      (kind === "agent" ? (row as AgentRecord).settings : row) as Record<string, unknown> | null;
    const was = settings(yield* readJson(before));
    const now = settings(yield* local.get(key));
    if (!type.restartFields.some((field) => was?.[field] !== now?.[field])) continue;
    for (const name of type.secrets ?? []) {
      const secret = secretKey(id, name);
      if (!touched.secrets.has(secret) && !retained.has(secret)) touched.secrets.set(secret, null);
    }
  }
});

// A rejected edit requires a full download. Keep serving the local copy until
// the last page proves which keys never reached the relay, even across restarts.
const reconcile = Effect.fnUntraced(function* (
  local: LocalStore,
  changes: AgentChange[],
  complete: boolean,
) {
  const sql = yield* accountDb;
  if (!(yield* sql`SELECT 1 FROM agent_unconfirmed LIMIT 1`).length) return;
  for (const { key } of changes) yield* sql`DELETE FROM agent_unconfirmed WHERE key = ${key}`;
  if (!complete) return;
  for (const { key } of yield* readKeys(yield* sql`SELECT key FROM agent_unconfirmed`))
    yield* local.set(key, null);
  yield* sql`DELETE FROM agent_entries WHERE key IN (SELECT key FROM agent_unconfirmed)`;
  yield* sql`DELETE FROM agent_unconfirmed`;
});

const readQueue = S.decodeUnknownEffect(
  S.Array(S.Struct({ mutation: S.fromJsonString(storedMutation) })),
);

export const applyPage = Effect.fnUntraced(function* (
  changes: AgentChange[],
  through: number,
  complete: boolean,
) {
  const sql = yield* accountDb;
  const touched = touching();
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* acknowledge(through);
      const local = yield* store(touched);
      for (const change of changes) {
        yield* local.set(change.key, change.value);
        if (change.value === null && change.key.startsWith("chat/"))
          yield* local.removeTurns(segments(change.key)[1]!);
      }
      yield* reconcile(local, changes, complete);
      const retained = new Set<string>();
      const queue = yield* readQueue(yield* sql`SELECT mutation FROM agent_outbox ORDER BY id`);
      for (const { mutation: queued } of queue) {
        if (!("secretRef" in queued)) yield* applyMutation(local, queued);
        else if (yield* local.get(agentKey(queued.agent))) {
          // Already committed to this device. A relay echo must not replace the newer key.
          const key = secretKey(queued.agent, queued.name);
          yield* local.set(key, true);
          retained.add(key);
          touched.secrets.delete(key);
        }
      }
      yield* retireOldCredentials(local, touched, retained);
      yield* maskSecrets(touched.secrets.keys());
    }),
  );
  return touched;
});
