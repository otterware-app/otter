import * as S from "effect/Schema";
import type { Batch, Change } from "@otter/contracts/accounting";

import type { Sql, SqlRow } from "./sql.ts";
import { int, text } from "./store.ts";

const readSnapshot = S.decodeUnknownSync(S.fromJsonString(S.declare(S.is(S.Json))));
const CHANGES =
  "SELECT c.*, b.at, b.actor_id, b.actor_name, b.undoes FROM ledger_changes c JOIN ledger_batches b ON b.id = c.batch";

export type ChangeStep = Pick<Change, "kind" | "target" | "before" | "after">;

export function changeStep(row: SqlRow): ChangeStep {
  return {
    kind: row.kind as Change["kind"],
    target: String(row.target),
    before: row.before === null ? null : readSnapshot(String(row.before)),
    after: row.after === null ? null : readSnapshot(String(row.after)),
  };
}

function toChange(row: SqlRow): Change {
  return {
    seq: int(row.seq),
    batch: String(row.batch),
    at: new Date(int(row.at)).toISOString(),
    actor: { id: String(row.actor_id), name: String(row.actor_name) },
    ...changeStep(row),
    undoes: text(row.undoes),
  };
}

export function historyQueries(sql: Sql) {
  /** The log from `since` on: what another device, a webhook or an audit reads. */
  function changes(since: number, limit: number): Change[] {
    return sql.all(`${CHANGES} WHERE c.seq > ? ORDER BY c.seq LIMIT ?`, since, limit).map(toChange);
  }

  function entryHistory(id: string): Change[] {
    return sql.all(`${CHANGES} WHERE c.target = ? ORDER BY c.seq DESC`, id).map(toChange);
  }

  function history(limit: number): Batch[] {
    return sql
      .all(
        `SELECT b.*, (SELECT COUNT(*) FROM ledger_changes c WHERE c.batch = b.id) AS changes,
           EXISTS (SELECT 1 FROM ledger_batches u WHERE u.undoes = b.id) AS undone
         FROM ledger_batches b ORDER BY b.seq DESC LIMIT ?`,
        limit,
      )
      .map((row) => ({
        batch: String(row.id),
        at: new Date(int(row.at)).toISOString(),
        actor: { id: String(row.actor_id), name: String(row.actor_name) },
        summary: String(row.summary),
        changes: int(row.changes),
        undoes: text(row.undoes),
        undone: row.undone === 1,
      }));
  }

  return { changes, history, entryHistory };
}
