import * as Snapshots from "./snapshots.ts";
import * as Effect from "effect/Effect";
import type { LedgerResult } from "./sql.ts";
import { SqlClient } from "effect/sql/SqlClient";
import * as Rows from "./rows.ts";

import type { Actor, Tab, createTabSchema, updateTabSchema } from "@otter/contracts/accounting";

import type { Core } from "./core.ts";
import { type Changed, ENTRIES, type TabState, conflict, notFound, same } from "./store.ts";

/** Money owed between the workspace and someone: who, and what their entries add up to. */
export function tabFunctions(core: Core) {
  const { newId, change, kinds } = core;

  const tabState = Effect.fnUntraced(function* (id: string): LedgerResult<TabState | null> {
    const sql = yield* SqlClient;
    const row = Rows.tab(yield* sql`SELECT * FROM ledger_tabs WHERE id = ${id} AND removed = 0`)[0];
    return row ? { name: row.name, kind: row.kind, archived: row.archived === 1 } : null;
  });

  const applyTab = Effect.fnUntraced(function* (
    id: string,
    state: TabState | null,
  ): LedgerResult<void> {
    const sql = yield* SqlClient;
    if (!state) {
      if (Rows.exists(yield* sql`SELECT 1 FROM ledger_layer WHERE tab_id = ${id} LIMIT 1`)[0])
        return yield* conflict("Entries are on it now.");
      yield* sql`UPDATE ledger_tabs SET removed = 1 WHERE id = ${id}`;
      return;
    }
    yield* sql`INSERT INTO ledger_tabs (id, name, kind, archived, position)
       VALUES (${id}, ${state.name}, ${state.kind}, ${state.archived ? 1 : 0}, (SELECT COALESCE(MAX(position), 0) + 1 FROM ledger_tabs))
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, kind = excluded.kind,
         archived = excluded.archived, removed = 0`;
  });

  /**
   * Money owed, each with what its entries add up to. Money that left on a tab is owed to the
   * workspace (an expense to be paid back, a loan given); money that came in is owed by it.
   */
  const tabs = Effect.fnUntraced(function* (): LedgerResult<Tab[]> {
    const sql = yield* SqlClient;
    const sums = new Map<string, { currency: string; balanceMinor: number }[]>();
    const seen = new Map<string, { entries: number; last: string | null }>();
    for (const row of Rows.tabTotal(
      yield* sql`SELECT y.tab_id AS tab, l.currency, -SUM(l.amount_minor) AS balance, COUNT(*) AS entries, MAX(l.booked_on) AS last
       FROM ${sql.literal(ENTRIES)} WHERE l.voided = 0 AND y.tab_id IS NOT NULL GROUP BY y.tab_id, l.currency`,
    )) {
      const id = row.tab;
      sums.set(id, [
        ...(sums.get(id) ?? []),
        { currency: row.currency, balanceMinor: row.balance },
      ]);
      const was = seen.get(id) ?? { entries: 0, last: null };
      const last = row.last;
      seen.set(id, {
        entries: was.entries + row.entries,
        last: was.last && last && was.last > last ? was.last : (last ?? was.last),
      });
    }
    return Rows.tab(
      yield* sql`SELECT * FROM ledger_tabs WHERE removed = 0 ORDER BY archived, position`,
    ).map((row) => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      archived: row.archived === 1,
      balances: sums.get(row.id) ?? [],
      entryCount: seen.get(row.id)?.entries ?? 0,
      lastOn: seen.get(row.id)?.last ?? null,
    }));
  });

  const tab = (id: string) =>
    Effect.gen(function* () {
      const found = (yield* tabs()).find((t) => t.id === id);
      if (!found) return yield* notFound("That tab");
      return found;
    });

  const createTab = Effect.fnUntraced(function* (
    actor: Actor,
    input: typeof createTabSchema.Type,
  ): LedgerResult<Changed<Tab>> {
    return yield* change<Tab>(
      actor,
      (t) => `Added ${t.name} to money owed`,
      (record) =>
        Effect.gen(function* () {
          const id = newId();
          const state: TabState = { name: input.name, kind: input.kind, archived: false };
          yield* applyTab(id, state);
          yield* record("tab", id, null, state);
          return yield* tab(id);
        }),
    );
  });

  const updateTab = Effect.fnUntraced(function* (
    actor: Actor,
    id: string,
    patch: typeof updateTabSchema.Type,
  ): LedgerResult<Changed<Tab>> {
    const before = yield* tabState(id);
    if (!before) return yield* notFound("That tab");
    const after = { ...before, ...patch };
    return yield* change(
      actor,
      () => `Edited ${after.name} in money owed`,
      (record) =>
        Effect.gen(function* () {
          if (!same(before, after)) {
            yield* applyTab(id, after);
            yield* record("tab", id, before, after);
          }
          return yield* tab(id);
        }),
    );
  });

  kinds.tab = {
    state: tabState,
    apply: (id, state) => applyTab(id, Snapshots.tab(state)),
  };

  return {
    tabState,
    applyTab,
    tabs,
    tab,
    createTab,
    updateTab,
  };
}
