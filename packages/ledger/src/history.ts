import * as Effect from "effect/Effect";
import type { LedgerResult } from "./sql.ts";
import { SqlClient } from "effect/sql/SqlClient";
import * as Rows from "./rows.ts";

import type { Batch, Change } from "@otter/contracts/accounting";

const CHANGES =
  "SELECT c.*, b.at, b.actor_id, b.actor_name, b.undoes FROM ledger_changes c JOIN ledger_batches b ON b.id = c.batch";

function changeStep(row: Rows.Step): Rows.Step {
  return {
    kind: row.kind,
    target: row.target,
    before: row.before,
    after: row.after,
  };
}

function toChange(row: Rows.Change): Change {
  return {
    seq: row.seq,
    batch: row.batch,
    at: new Date(row.at).toISOString(),
    actor: { id: row.actor_id, name: row.actor_name },
    ...changeStep(row),
    undoes: row.undoes,
  };
}

export function historyQueries() {
  /** The log from `since` on: what another device, a webhook or an audit reads. */
  const changes = Effect.fnUntraced(function* (
    since: number,
    limit: number,
  ): LedgerResult<Change[]> {
    const sql = yield* SqlClient;
    return Rows.change(
      yield* sql`${sql.literal(CHANGES)} WHERE c.seq > ${since} ORDER BY c.seq LIMIT ${limit}`,
    ).map(toChange);
  });

  const entryHistory = Effect.fnUntraced(function* (id: string): LedgerResult<Change[]> {
    const sql = yield* SqlClient;
    return Rows.change(
      yield* sql`${sql.literal(CHANGES)} WHERE c.target = ${id} ORDER BY c.seq DESC`,
    ).map(toChange);
  });

  const history = Effect.fnUntraced(function* (limit: number): LedgerResult<Batch[]> {
    const sql = yield* SqlClient;
    return Rows.batch(
      yield* sql`SELECT b.*, (SELECT COUNT(*) FROM ledger_changes c WHERE c.batch = b.id) AS changes,
           EXISTS (SELECT 1 FROM ledger_batches u WHERE u.undoes = b.id) AS undone
         FROM ledger_batches b ORDER BY b.seq DESC LIMIT ${limit}`,
    ).map((row) => ({
      batch: row.id,
      at: new Date(row.at).toISOString(),
      actor: { id: row.actor_id, name: row.actor_name },
      summary: row.summary,
      changes: row.changes,
      undoes: row.undoes,
      undone: row.undone === 1,
    }));
  });

  return { changes, history, entryHistory };
}
