import { readableItems } from "@otter/shared/schema";
import * as S from "effect/Schema";
import { attempt, evaluate } from "../effects.ts";
import * as Effect from "effect/Effect";
import { AGENT_SYNC_BATCH } from "@otter/contracts/agent-sync";
import { mutationSchema } from "./outbox.ts";
import { accountDb, setState, state } from "./account-store.ts";
import { withSecretWrite } from "./agent-secrets.ts";
import { getOtterUser } from "./otter-account.ts";
import { clearUnusedSecrets, protectChanges } from "./outbox-secrets.ts";

const readIds = S.decodeUnknownEffect(S.Array(S.Struct({ id: S.Finite })));
const readGrouped = S.decodeUnknownEffect(
  S.Array(
    S.Struct({
      id: S.Finite,
      size: S.NullOr(S.Finite),
      op: S.NullOr(S.String),
      agent: S.NullOr(S.String),
    }),
  ),
);

// Older queues didn't store edit boundaries. Keep adjacent settings and credentials
// for the same agent in one request. Existing boundaries and mutation IDs are final.
const restoreGroups = Effect.gen(function* () {
  const sql = yield* accountDb;
  const rows = yield* readGrouped(
    yield* sql`
    SELECT id, size, json_extract(mutation, '$.op') AS op, CASE json_extract(mutation, '$.op')
      WHEN 'agent.set' THEN json_extract(mutation, '$.id')
      WHEN 'agent.device' THEN json_extract(mutation, '$.id')
      WHEN 'secret.set' THEN json_extract(mutation, '$.agent')
    END AS agent
    FROM agent_outbox LEFT JOIN agent_outbox_groups ON id = first_id
    ORDER BY id
  `,
  );
  for (let i = 0; i < rows.length;) {
    const row = rows[i]!;
    if (row.size) {
      i += row.size;
      continue;
    }
    const start = i++;
    if (!row.agent) continue;
    const limit = start + AGENT_SYNC_BATCH.mutations;
    const adjacent = () => i < rows.length && !rows[i]!.size && rows[i]!.agent === row.agent;
    while (i < limit && adjacent()) i++;
    if (adjacent()) {
      // Prefer a boundary between ordinary settings edits. For repeated pairings,
      // cut at the start of the next edit, in the order used by that install.
      while (i > start && (rows[i - 1]!.op === "secret.set" || rows[i]!.op === "secret.set")) i--;
      if (i === start) {
        i = limit;
        while (i > start && rows[i]!.op !== row.op) i--;
        if (i === start) return yield* Effect.fail(new Error("Too many changes to one agent."));
      }
    }
    yield* sql`INSERT INTO agent_outbox_groups (first_id, size) VALUES (${row.id}, ${i - start})`;
  }
});

export type ReadOutbox = (user: string) => Promise<string | null>;

const installedQueue = S.Struct({
  client: S.String,
  sent: S.Finite,
  nextId: S.Finite,
  outbox: readableItems(S.Struct({ id: S.Finite, mutation: mutationSchema })),
});

// The user can keep editing offline while the original queue is unavailable.
// Only unsubmitted local IDs can move, and all must follow the Swift watermark.
const reserveIds = Effect.fnUntraced(function* (through: number) {
  const sql = yield* accountDb;
  const ids = yield* readIds(yield* sql`SELECT id FROM agent_outbox ORDER BY id DESC`);
  for (const { id } of ids) {
    yield* sql`UPDATE agent_outbox SET id = id + ${through} WHERE id = ${id}`;
    yield* sql`UPDATE agent_outbox_groups SET first_id = first_id + ${through} WHERE first_id = ${id}`;
  }
  yield* sql`UPDATE agent_sync_state SET value = json_set(value, '$.pending', json_extract(value, '$.pending') + ${through})
    WHERE key GLOB 'secret/*' AND json_type(value, '$.pending') = 'integer'`;
});
const readInstalledQueue = S.decodeUnknownSync(installedQueue);

export const restoreAgentOutbox = Effect.fnUntraced(function* (
  user: string,
  read: ReadOutbox,
  active: () => boolean,
) {
  const owner = getOtterUser();
  const current = Effect.gen(function* () {
    return active() && getOtterUser() === owner && (yield* state("user")) === user;
  });
  if (
    owner?.id !== user ||
    !(yield* current) ||
    (yield* state("client")) ||
    (yield* state("swift-outbox")) ||
    (yield* state("account-cleared"))
  )
    return;
  const raw = yield* attempt(() => read(user));
  if (!raw || !(yield* current)) return;
  const { client, sent, nextId, outbox } = yield* evaluate(() =>
    readInstalledQueue(JSON.parse(raw)),
  );
  if (!client || !Array.isArray(outbox) || !outbox.length) return;
  const newest = Math.max(outbox.at(-1)!.id, sent, nextId - 1);
  yield* withSecretWrite(
    Effect.gen(function* () {
      if (!(yield* current) || (yield* state("client"))) return;
      const sql = yield* accountDb;
      yield* Effect.gen(function* () {
        const stored = yield* protectChanges(
          outbox.map(({ mutation }) => mutation),
          current,
        );
        if (!(yield* current) || (yield* state("client"))) return;
        yield* sql.withTransaction(
          Effect.gen(function* () {
            yield* reserveIds(newest);
            for (const [index, { id }] of outbox.entries())
              yield* sql`INSERT INTO agent_outbox (id, mutation) VALUES (${id}, ${JSON.stringify(stored[index])})`;
            yield* sql`UPDATE sqlite_sequence SET seq = max(seq, ${newest}, (SELECT max(id) FROM agent_outbox))
              WHERE name = 'agent_outbox'`;
            yield* restoreGroups;
            yield* setState("client", client);
            yield* setState("sent", sent);
            yield* setState("swift-outbox", true);
          }),
        );
      }).pipe(Effect.ensuring(Effect.orDie(clearUnusedSecrets)));
    }),
  );
});
const readUnprotected = S.decodeUnknownEffect(
  S.Array(S.Struct({ id: S.Finite, mutation: S.String })),
);
const readMutations = S.decodeUnknownEffect(S.mutable(S.Array(S.fromJsonString(mutationSchema))));

// Older clients stored secret.set in the same form they sent it. Preserve the
// mutation id and the relay's deduplication watermark on upgrade.
export const protectInstalledChanges = Effect.fnUntraced(function* (
  current: Effect.Effect<boolean, Error>,
) {
  const sql = yield* accountDb;
  yield* sql.withTransaction(restoreGroups);
  const rows = yield* readUnprotected(
    yield* sql`
    SELECT id, mutation FROM agent_outbox
    WHERE json_extract(mutation, '$.op') = 'secret.set'
      AND json_type(mutation, '$.value') = 'text'
  `,
  );
  yield* Effect.gen(function* () {
    if (!rows.length) return;
    const queued = yield* readMutations(rows.map((row) => row.mutation));
    const stored = yield* protectChanges(queued, current);
    if (!(yield* current)) return;
    yield* sql.withTransaction(
      Effect.forEach(
        rows,
        (row, i) =>
          sql`UPDATE agent_outbox SET mutation = ${JSON.stringify(stored[i])}
            WHERE id = ${row.id} AND mutation = ${row.mutation}`,
        { discard: true },
      ),
    );
  }).pipe(Effect.ensuring(Effect.orDie(clearUnusedSecrets)));
});
