import { readableItems } from "@otter/shared/schema";
import * as S from "effect/Schema";
import { attempt, evaluate } from "../effects.ts";
import * as Effect from "effect/Effect";
import { AGENT_SYNC_BATCH } from "@otter/contracts/agent-sync";
import { mutationSchema } from "./outbox.ts";
import type { SqlDatabase } from "../platform.ts";
import { accountDb, setState, state, transaction } from "./account-store.ts";
import { withSecretWrite } from "./agent-secrets.ts";
import { getOtterUser } from "./otter-account.ts";
import { clearUnusedSecrets, protectChanges } from "./outbox-secrets.ts";

// Older queues didn't store edit boundaries. Keep adjacent settings and credentials
// for the same agent in one request. Existing boundaries and mutation IDs are final.
function restoreGroups(db: SqlDatabase) {
  const rows = db
    .prepare(`
    SELECT id, size, json_extract(mutation, '$.op') AS op, CASE json_extract(mutation, '$.op')
      WHEN 'agent.set' THEN json_extract(mutation, '$.id')
      WHEN 'agent.device' THEN json_extract(mutation, '$.id')
      WHEN 'secret.set' THEN json_extract(mutation, '$.agent')
    END AS agent
    FROM agent_outbox LEFT JOIN agent_outbox_groups ON id = first_id
    ORDER BY id
  `)
    .all();
  const group = db.prepare("INSERT INTO agent_outbox_groups (first_id, size) VALUES (?, ?)");
  for (let i = 0; i < rows.length;) {
    const row = rows[i]!;
    if (row.size) {
      i += Number(row.size);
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
        if (i === start) throw new Error("Too many changes to one agent.");
      }
    }
    group.run(Number(row.id), i - start);
  }
}

export type ReadOutbox = (user: string) => Promise<string | null>;

const installedQueue = S.Struct({
  client: S.String,
  sent: S.Finite,
  nextId: S.Finite,
  outbox: readableItems(S.Struct({ id: S.Finite, mutation: mutationSchema })),
});

// The user can keep editing offline while the original queue is unavailable.
// Only unsubmitted local IDs can move, and all must follow the Swift watermark.
function reserveIds(db: SqlDatabase, through: number) {
  const move = db.prepare("UPDATE agent_outbox SET id = id + ? WHERE id = ?");
  const group = db.prepare(
    "UPDATE agent_outbox_groups SET first_id = first_id + ? WHERE first_id = ?",
  );
  for (const { id } of db.prepare("SELECT id FROM agent_outbox ORDER BY id DESC").all()) {
    move.run(through, Number(id));
    group.run(through, Number(id));
  }
  db.prepare(`UPDATE agent_sync_state SET value = json_set(value, '$.pending', json_extract(value, '$.pending') + ?)
    WHERE key GLOB 'secret/*' AND json_type(value, '$.pending') = 'integer'`).run(through);
}
const readInstalledQueue = S.decodeUnknownSync(installedQueue);

export const restoreAgentOutbox = Effect.fnUntraced(function* (
  user: string,
  read: ReadOutbox,
  active: () => boolean,
) {
  const owner = getOtterUser();
  const current = () => active() && getOtterUser() === owner && state("user") === user;
  if (
    owner?.id !== user ||
    !current() ||
    state("client") ||
    state("swift-outbox") ||
    state("account-cleared")
  )
    return;
  const raw = yield* attempt(() => read(user));
  if (!raw || !current()) return;
  const { client, sent, nextId, outbox } = yield* evaluate(() =>
    readInstalledQueue(JSON.parse(raw)),
  );
  if (!client || !Array.isArray(outbox) || !outbox.length) return;
  const newest = Math.max(outbox.at(-1)!.id, sent, nextId - 1);
  yield* withSecretWrite(
    Effect.gen(function* () {
      if (!current() || state("client")) return;
      const db = accountDb();
      yield* Effect.gen(function* () {
        const stored = yield* protectChanges(
          outbox.map(({ mutation }) => mutation),
          current,
        );
        if (!current() || state("client")) return;
        yield* evaluate(() =>
          transaction(db, () => {
            reserveIds(db, newest);
            const insert = db.prepare("INSERT INTO agent_outbox (id, mutation) VALUES (?, ?)");
            outbox.forEach(({ id }, index) => insert.run(id, JSON.stringify(stored[index])));
            db.prepare(`UPDATE sqlite_sequence SET seq = max(seq, ?, (SELECT max(id) FROM agent_outbox))
          WHERE name = 'agent_outbox'`).run(newest);
            restoreGroups(db);
            setState("client", client);
            setState("sent", sent);
            setState("swift-outbox", true);
          }),
        );
      }).pipe(Effect.ensuring(Effect.orDie(clearUnusedSecrets(db))));
    }),
  );
});
const readMutation = S.decodeUnknownSync(mutationSchema);

// Older clients stored secret.set in the same form they sent it. Preserve the
// mutation id and the relay's deduplication watermark on upgrade.
export const protectInstalledChanges = Effect.fnUntraced(function* (
  db: SqlDatabase,
  current: () => boolean,
) {
  yield* evaluate(() => transaction(db, () => restoreGroups(db)));
  const rows = db
    .prepare(`
    SELECT id, mutation FROM agent_outbox
    WHERE json_extract(mutation, '$.op') = 'secret.set'
      AND json_type(mutation, '$.value') = 'text'
  `)
    .all();
  yield* Effect.gen(function* () {
    if (!rows.length) return;
    const queued = yield* evaluate(() =>
      rows.map((row) => readMutation(JSON.parse(String(row.mutation)))),
    );
    const stored = yield* protectChanges(queued, current);
    if (!current()) return;
    yield* evaluate(() =>
      transaction(db, () => {
        const update = db.prepare(
          "UPDATE agent_outbox SET mutation = ? WHERE id = ? AND mutation = ?",
        );
        rows.forEach((row, i) =>
          update.run(JSON.stringify(stored[i]), Number(row.id), String(row.mutation)),
        );
      }),
    );
  }).pipe(Effect.ensuring(Effect.orDie(clearUnusedSecrets(db))));
});
