import type { Change, Tab, Workspace, WorkspaceExport } from "@otter/contracts/accounting";

import type { Core } from "./core.ts";
import { csv, decimal } from "./csv.ts";
import { type SqlRow } from "./sql.ts";
import { readRaw, ENTRIES, ENTRY_COLUMNS, type Filter, int, text } from "./store.ts";

/** The ledger as a file: the entries shown as CSV, or the whole workspace. */
export function exportFunctions(core: Core, tabs: () => Tab[]) {
  const { sql, now, accounts, categories, toEntries, filterSql, changes } = core;

  /** Every entry the filter matches, a page at a time so no statement grows with the ledger. */
  function* matching(filter: Partial<Filter>): Generator<SqlRow> {
    const { cte, where, params } = filterSql(filter);
    for (let after = 0; ;) {
      const rows = sql.all(
        `${cte}SELECT ${ENTRY_COLUMNS}, l.raw, i.name AS import_name FROM ${ENTRIES}
         LEFT JOIN ledger_imports i ON i.id = l.import_id
         WHERE ${where} AND l.seq > ? ORDER BY l.seq LIMIT 500`,
        ...params,
        after,
      );
      yield* rows;
      if (rows.length < 500) return;
      after = int(rows.at(-1)!.seq);
    }
  }

  function* allChanges(): Generator<Change> {
    for (let since = 0; ;) {
      const page = changes(since, 500);
      yield* page;
      if (page.length < 500) return;
      since = page.at(-1)!.seq;
    }
  }

  function exportCsv(filter: Partial<Filter>): string {
    const accountNames = new Map(accounts().map((a) => [a.id, a.name]));
    const all = categories();
    const categoryName = (id: string | null) => {
      const found = all.find((c) => c.id === id);
      const parent = all.find((c) => c.id === found?.parentId);
      return found ? (parent ? `${parent.name}: ${found.name}` : found.name) : "";
    };
    const owed = new Map(tabs().map((t) => [t.id, t.name]));
    const rows = [...matching(filter)];
    const list = toEntries(rows).sort((a, b) => (a.bookedOn < b.bookedOn ? -1 : 1));
    return csv(
      [
        "Date",
        "Account",
        "Description",
        "Merchant",
        "Counterparty",
        "Counterparty account",
        "Reference",
        "Category",
        "Owed",
        "Amount",
        "Currency",
        "Note",
        "Tags",
        "Source",
        "Id",
      ],
      list.flatMap((e) =>
        (e.splits.length ? e.splits : [null]).map((split) => [
          e.bookedOn,
          accountNames.get(e.accountId) ?? "",
          e.description,
          e.merchant ?? "",
          e.counterparty ?? "",
          e.counterpartyAccount ?? "",
          e.reference ?? "",
          categoryName(split ? split.categoryId : e.categoryId) || (e.pairedWith ? "Transfer" : ""),
          owed.get(e.tabId ?? "") ?? "",
          { number: decimal(split ? split.amountMinor : e.amountMinor, e.currency) },
          e.currency,
          split?.note || e.note,
          e.tags.join(", "),
          e.source,
          e.id,
        ]),
      ),
    );
  }

  function exportAll(workspace: Pick<Workspace, "name" | "kind" | "currency">): WorkspaceExport {
    const rows = [...matching({})];
    const list = toEntries(rows);
    return {
      format: "otter-accounting",
      version: 1,
      exportedAt: new Date(now()).toISOString(),
      workspace,
      accounts: accounts(),
      categories: categories(),
      tabs: tabs(),
      entries: list.map((e, i) => ({
        ...e,
        raw: rows[i]!.raw === null ? null : readRaw(String(rows[i]!.raw)),
        importName: text(rows[i]!.import_name),
      })),
      changes: [...allChanges()],
    };
  }

  return {
    matching,
    allChanges,
    exportCsv,
    exportAll,
  };
}
