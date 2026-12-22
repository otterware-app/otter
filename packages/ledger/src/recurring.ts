import * as Snapshots from "./snapshots.ts";
import * as Effect from "effect/Effect";
import type { LedgerResult } from "./sql.ts";
import { SqlClient } from "effect/sql/SqlClient";
import * as Rows from "./rows.ts";

import type { Actor, Forecast } from "@otter/contracts/accounting";

import type { Core } from "./core.ts";
import { project } from "./forecast.ts";
import { type Changed, ENTRIES, notFound, same } from "./store.ts";

/** The forecast over the booked lines, and the series the user said not to expect. */
export function recurringFunctions(core: Core) {
  const { now, change, accounts, kinds } = core;

  const recurringState = Effect.fnUntraced(function* (
    id: string,
  ): LedgerResult<{ off: true; name: string } | null> {
    const sql = yield* SqlClient;
    const row = Rows.name(yield* sql`SELECT name FROM ledger_recurring_off WHERE id = ${id}`)[0];
    return row ? { off: true, name: row.name } : null;
  });

  const applyRecurring = Effect.fnUntraced(function* (
    id: string,
    state: { off: true; name: string } | null,
  ): LedgerResult<void> {
    const sql = yield* SqlClient;
    if (state)
      yield* sql`INSERT OR REPLACE INTO ledger_recurring_off (id, name) VALUES (${id}, ${state.name})`;
    else yield* sql`DELETE FROM ledger_recurring_off WHERE id = ${id}`;
  });

  /** What recurs in the last two years of the ledger, and where it takes each account from today. */
  const forecast = Effect.fnUntraced(function* (days: number): LedgerResult<Forecast> {
    const sql = yield* SqlClient;
    const today = new Date(now()).toISOString().slice(0, 10);
    const lines = Rows.recurring(
      yield* sql`SELECT l.id, l.account_id, l.booked_on, l.amount_minor, l.currency, l.description, l.counterparty,
           y.merchant, y.category_id,
           (SELECT p.account_id FROM ledger_lines p WHERE p.id = y.paired_with AND p.voided = 0) AS transfer_to
         FROM ${sql.literal(ENTRIES)} WHERE l.voided = 0 AND l.booked_on BETWEEN date(${today}, '-800 days') AND ${today}
         ORDER BY l.booked_on, l.seq`,
    ).map((row) => ({
      id: row.id,
      accountId: row.account_id,
      bookedOn: row.booked_on,
      amountMinor: row.amount_minor,
      currency: row.currency,
      description: row.description,
      counterparty: row.counterparty,
      merchant: row.merchant,
      categoryId: row.category_id,
      transferTo: row.transfer_to,
    }));
    const off = new Set(
      Rows.id(yield* sql`SELECT id FROM ledger_recurring_off`).map((row) => row.id),
    );
    return project(lines, yield* accounts(), off, today, days);
  });

  /** Says a series the ledger found isn't one to expect (`off`), or that it is after all. */
  const setRecurring = Effect.fnUntraced(function* (
    actor: Actor,
    id: string,
    off: boolean,
  ): LedgerResult<Changed<null>> {
    const found = (yield* forecast(60)).recurring.find((r) => r.id === id);
    const before = yield* recurringState(id);
    if (!found && !before) return yield* notFound("That recurring payment");
    const name = found?.name ?? before!.name;
    return yield* change(
      actor,
      () => (off ? `Stopped expecting ${name}` : `Expecting ${name} again`),
      (record) =>
        Effect.gen(function* () {
          const after = off ? ({ off: true, name } as const) : null;
          if (same(before, after)) return null;
          yield* applyRecurring(id, after);
          yield* record("recurring", id, before, after);
          return null;
        }),
    );
  });

  kinds.recurring = {
    state: recurringState,
    apply: (id, state) => applyRecurring(id, Snapshots.recurring(state)),
  };

  return {
    recurringState,
    applyRecurring,
    forecast,
    setRecurring,
  };
}
