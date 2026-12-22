import type { Actor, Tab, createTabSchema, updateTabSchema } from "@otter/contracts/accounting";

import type { Core } from "./core.ts";
import {
  type Changed,
  ENTRIES,
  type TabState,
  conflict,
  int,
  notFound,
  same,
  text,
} from "./store.ts";

/** Money owed between the workspace and someone: who, and what their entries add up to. */
export function tabFunctions(core: Core) {
  const { sql, newId, change, kinds } = core;

  function tabState(id: string): TabState | null {
    const row = sql.all("SELECT * FROM ledger_tabs WHERE id = ? AND removed = 0", id)[0];
    return row
      ? { name: String(row.name), kind: row.kind as Tab["kind"], archived: row.archived === 1 }
      : null;
  }

  function applyTab(id: string, state: TabState | null): void {
    if (!state) {
      if (sql.all("SELECT 1 FROM ledger_layer WHERE tab_id = ? LIMIT 1", id)[0])
        throw conflict("Entries are on it now.");
      sql.run("UPDATE ledger_tabs SET removed = 1 WHERE id = ?", id);
      return;
    }
    sql.run(
      `INSERT INTO ledger_tabs (id, name, kind, archived, position)
       VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM ledger_tabs))
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, kind = excluded.kind,
         archived = excluded.archived, removed = 0`,
      id,
      state.name,
      state.kind,
      state.archived ? 1 : 0,
    );
  }

  /**
   * Money owed, each with what its entries add up to. Money that left on a tab is owed to the
   * workspace (an expense to be paid back, a loan given); money that came in is owed by it.
   */
  function tabs(): Tab[] {
    const sums = new Map<string, { currency: string; balanceMinor: number }[]>();
    const seen = new Map<string, { entries: number; last: string | null }>();
    for (const row of sql.all(
      `SELECT y.tab_id AS tab, l.currency, -SUM(l.amount_minor) AS balance, COUNT(*) AS entries, MAX(l.booked_on) AS last
       FROM ${ENTRIES} WHERE l.voided = 0 AND y.tab_id IS NOT NULL GROUP BY y.tab_id, l.currency`,
    )) {
      const id = String(row.tab);
      sums.set(id, [
        ...(sums.get(id) ?? []),
        { currency: String(row.currency), balanceMinor: int(row.balance) },
      ]);
      const was = seen.get(id) ?? { entries: 0, last: null };
      const last = text(row.last);
      seen.set(id, {
        entries: was.entries + int(row.entries),
        last: was.last && last && was.last > last ? was.last : (last ?? was.last),
      });
    }
    return sql
      .all("SELECT * FROM ledger_tabs WHERE removed = 0 ORDER BY archived, position")
      .map((row) => ({
        id: String(row.id),
        name: String(row.name),
        kind: row.kind as Tab["kind"],
        archived: row.archived === 1,
        balances: sums.get(String(row.id)) ?? [],
        entryCount: seen.get(String(row.id))?.entries ?? 0,
        lastOn: seen.get(String(row.id))?.last ?? null,
      }));
  }

  const tab = (id: string) => {
    const found = tabs().find((t) => t.id === id);
    if (!found) throw notFound("That tab");
    return found;
  };

  function createTab(actor: Actor, input: typeof createTabSchema.Type): Changed<Tab> {
    return change(
      actor,
      (t) => `Added ${t.name} to money owed`,
      (record) => {
        const id = newId();
        const state: TabState = { name: input.name, kind: input.kind, archived: false };
        applyTab(id, state);
        record("tab", id, null, state);
        return tab(id);
      },
    );
  }

  function updateTab(actor: Actor, id: string, patch: typeof updateTabSchema.Type): Changed<Tab> {
    const before = tabState(id);
    if (!before) throw notFound("That tab");
    const after = { ...before, ...patch };
    return change(
      actor,
      () => `Edited ${after.name} in money owed`,
      (record) => {
        if (!same(before, after)) {
          applyTab(id, after);
          record("tab", id, before, after);
        }
        return tab(id);
      },
    );
  }

  kinds.tab = { state: tabState, apply: (id, state) => applyTab(id, state as TabState | null) };

  return {
    tabState,
    applyTab,
    tabs,
    tab,
    createTab,
    updateTab,
  };
}
