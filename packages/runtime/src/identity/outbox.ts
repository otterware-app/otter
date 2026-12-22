import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import type * as Statement from "effect/sql/Statement";
import {
  AGENT_SYNC_BATCH,
  AGENT_SYNC_TURNS,
  fitTurn,
  type AgentMutation,
  type AgentSyncRequest,
} from "@otter/contracts/agent-sync";
import type { ChatTurn } from "@otter/contracts/chats";
import { accountDb, state } from "./account-store.ts";
import { openChange, type StoredMutation } from "./outbox-secrets.ts";

const operation = S.Struct({ op: S.String });
const secret = S.StructWithRest(
  S.Struct({ op: S.Literal("secret.set"), agent: S.String, name: S.String }),
  [S.Record(recordKey, S.Unknown)],
);
const credential = S.StructWithRest(
  S.Struct({ ...secret.schema.fields, value: S.NullOr(S.String) }),
  secret.records,
);
const isOperation = S.is(operation);
const isCredential = S.is(credential);
// Re-send the original mutation even if another version wrote fields or operations we don't know.
export const mutationSchema = S.declare((value): value is AgentMutation => {
  return isOperation(value) && (value.op !== "secret.set" || isCredential(value));
});
export const storedMutation: S.ConstraintDecoder<StoredMutation> = S.Union([
  mutationSchema,
  S.StructWithRest(
    S.Struct({ ...secret.schema.fields, secretRef: S.String, bytes: S.Finite }),
    secret.records,
  ),
]);
type Queued = AgentSyncRequest["mutations"][number];
const PART_BYTES = 1_000_000;
const utf8 = new TextEncoder();
const bytes = (text: string) => utf8.encode(text).byteLength;

export function parts(mutation: AgentMutation): AgentMutation[] {
  if (mutation.op !== "turns") return [mutation];
  const base = bytes(JSON.stringify({ ...mutation, put: [] }));
  const out: AgentMutation[] = [];
  let part: ChatTurn[] = [];
  let size = base;
  for (const original of mutation.put) {
    const turn = fitTurn(original);
    const length = bytes(JSON.stringify(turn));
    if (part.length && (part.length === AGENT_SYNC_TURNS || size + 1 + length > PART_BYTES)) {
      out.push({ ...mutation, put: part });
      part = [];
      size = base;
    }
    size += length + (part.length ? 1 : 0);
    part.push(turn);
  }
  out.push({ ...mutation, put: part });
  return out;
}
const queuedRow = S.Struct({ id: S.Finite, mutation: S.fromJsonString(mutationSchema) });
const readIds = S.decodeUnknownEffect(S.Array(S.Struct({ id: S.Finite })));
const readRows = S.decodeUnknownEffect(S.Array(queuedRow));

// Never change an id once a request carrying it might have reached the relay.
const joinable = Effect.fnUntraced(function* (mutation: AgentMutation) {
  const sql = yield* accountDb;
  let key: string;
  let matches: Statement.Fragment;
  if (mutation.op === "pref.set" && !mutation.missing) {
    key = mutation.name;
    matches = sql`json_extract(mutation, '$.name') = ${key}`;
  } else if (mutation.op === "turns" && !mutation.imported) {
    key = mutation.chat;
    matches = sql`json_extract(mutation, '$.chat') = ${key} AND json_extract(mutation, '$.imported') IS NULL`;
  } else if (mutation.op === "chat.set" && !mutation.ifNewer) {
    key = mutation.chat.id;
    matches = sql`json_extract(mutation, '$.chat.id') = ${key} AND json_extract(mutation, '$.ifNewer') IS NULL`;
  } else return;
  let since = (yield* state("sent")) ?? 0;
  if (mutation.op !== "pref.set") {
    const [deleted] = yield* readIds(
      yield* sql`SELECT id FROM agent_outbox WHERE id > ${since} AND json_extract(mutation, '$.op') = 'chat.delete'
        AND json_extract(mutation, '$.id') = ${key} ORDER BY id DESC LIMIT 1`,
    );
    since = deleted?.id ?? since;
  }
  const [queued] = yield* readRows(
    yield* sql`SELECT id, mutation FROM agent_outbox WHERE id > ${since}
      AND json_extract(mutation, '$.op') = ${mutation.op} AND ${matches} ORDER BY id DESC LIMIT 1`,
  );
  return queued;
});

function joined(queued: AgentMutation, mutation: AgentMutation): AgentMutation {
  if (queued.op === "chat.set" && mutation.op === "chat.set")
    return { op: "chat.set", chat: { ...queued.chat, ...mutation.chat } };
  if (queued.op === "turns" && mutation.op === "turns") {
    const put = new Map(queued.put.map((turn) => [turn.id, turn]));
    for (const turn of mutation.put) put.set(turn.id, turn);
    const order = new Set(mutation.order);
    const removed = [...new Set([...(queued.removed ?? []), ...(mutation.removed ?? [])])].filter(
      (id) => !order.has(id),
    );
    return {
      op: "turns",
      chat: mutation.chat,
      put: [...put.values()].filter((turn) => order.has(turn.id)),
      order: mutation.order,
      ...(removed.length > 0 && { removed }),
    };
  }
  return mutation;
}

function connectionId(change: StoredMutation) {
  switch (change.op) {
    case "agent.set":
    case "agent.device":
      return change.id;
    case "secret.set":
      return change.agent;
  }
}

const enqueue = Effect.fnUntraced(function* (mutation: StoredMutation) {
  const sql = yield* accountDb;
  const queued = "secretRef" in mutation ? undefined : yield* joinable(mutation);
  if (queued && !("secretRef" in mutation)) {
    const combined = joined(queued.mutation, mutation);
    if (combined.op !== "turns" || combined.put.length <= AGENT_SYNC_TURNS) {
      const both = JSON.stringify(combined);
      if (bytes(both) <= PART_BYTES) {
        yield* sql`UPDATE agent_outbox SET mutation = ${both} WHERE id = ${queued.id}`;
        return;
      }
    }
  }
  yield* sql`INSERT INTO agent_outbox (mutation) VALUES (${JSON.stringify(mutation)})`;
});

// An address and its credentials are one edit. Store the boundary locally so that
// retries and app restarts keep them in the same relay transaction.
export const queueChanges = Effect.fnUntraced(function* (mutations: StoredMutation[]) {
  const sql = yield* accountDb;
  const connections = new Map<string, number>();
  for (let i = 0; i < mutations.length;) {
    const start = i;
    const mutation = mutations[i++]!;
    const agent = connectionId(mutation);
    yield* enqueue(mutation);
    if (!agent) continue;
    while (i < mutations.length && connectionId(mutations[i]!) === agent)
      yield* enqueue(mutations[i++]!);
    const size = i - start;
    if (size > AGENT_SYNC_BATCH.mutations)
      return yield* Effect.fail(new Error("Too many changes to one agent."));
    const [first] = yield* readIds(
      yield* sql`SELECT id FROM agent_outbox ORDER BY id DESC LIMIT 1 OFFSET ${size - 1}`,
    );
    yield* sql`INSERT INTO agent_outbox_groups (first_id, size) VALUES (${first!.id}, ${size})`;
    connections.set(agent, first!.id);
  }
  return connections;
});

export const acknowledge = Effect.fnUntraced(function* (through: number) {
  const sql = yield* accountDb;
  yield* sql`DELETE FROM agent_outbox WHERE id <= ${through}`;
  yield* sql`DELETE FROM agent_outbox_groups WHERE first_id <= ${through}`;
});

const readSizes = S.decodeUnknownEffect(
  S.Array(S.Struct({ id: S.Finite, bytes: S.Finite, size: S.NullOr(S.Finite) })),
);
const readQueue = S.decodeUnknownEffect(
  S.Array(S.Struct({ id: S.Finite, mutation: S.fromJsonString(storedMutation) })),
);

export const nextBatch = Effect.fnUntraced(function* (
  isolate: boolean,
  client: string,
  since: number,
) {
  const sql = yield* accountDb;
  const rows = yield* readSizes(
    yield* sql`
    SELECT id, coalesce(json_extract(mutation,'$.bytes'), length(CAST(mutation AS BLOB))) AS bytes, size
    FROM agent_outbox LEFT JOIN agent_outbox_groups ON id = first_id
    ORDER BY id LIMIT ${AGENT_SYNC_BATCH.mutations}`,
  );
  let length = bytes(JSON.stringify({ client, since, mutations: [] }));
  let groups = 0;
  let count = 0;
  while (count < rows.length) {
    const end = count + (rows[count]!.size ?? 1);
    if (end > rows.length) break;
    for (let i = count; i < end; i++) {
      const row = rows[i]!;
      length += row.bytes + `{"id":${row.id},"mutation":}`.length + (i ? 1 : 0);
    }
    if (count && length > AGENT_SYNC_BATCH.bytes) break;
    count = end;
    groups++;
    if (isolate) break;
  }
  const mutations = count
    ? yield* readQueue(yield* sql`SELECT id, mutation FROM agent_outbox ORDER BY id LIMIT ${count}`)
    : [];
  return { mutations, groups };
});

export const openBatch = Effect.fnUntraced(function* (
  batch: Effect.Success<ReturnType<typeof nextBatch>>["mutations"],
) {
  const opened: Queued[] = [];
  for (const { id, mutation } of batch)
    opened.push({ id, mutation: "secretRef" in mutation ? yield* openChange(mutation) : mutation });
  return opened;
});
