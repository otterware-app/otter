import * as Effect from "effect/Effect";
import type { LedgerResult, QueryEffect } from "./sql.ts";
import { SqlClient } from "effect/sql/SqlClient";
import * as Rows from "./rows.ts";

import type { Change, Tab, Workspace, WorkspaceExport } from "@otter/contracts/accounting";

import type { Core } from "./core.ts";
import { csv, decimal } from "./csv.ts";

import { ENTRIES, ENTRY_COLUMNS, type Filter } from "./store.ts";

/** The ledger as a file: the entries shown as CSV, or the whole workspace. */
export function exportFunctions(core: Core, tabs: () => QueryEffect<Tab[]>) {
  const { now, accounts, categories, toEntries, filterSql, changes } = core;

  /** Every entry the filter matches, a page at a time so no statement grows with the ledger. */
  const matching = Effect.fnUntraced(function* (
    filter: Partial<Filter>,
  ): LedgerResult<Rows.Detail[]> {
    const sql = yield* SqlClient;
    const result: Rows.Detail[] = [];
    const { cte, where, params } = filterSql(filter);
    for (let after = 0; ;) {
      const rows = Rows.detail(
        yield* sql.unsafe(
          `${cte}SELECT ${ENTRY_COLUMNS}, l.raw, i.name AS import_name FROM ${ENTRIES}
         LEFT JOIN ledger_imports i ON i.id = l.import_id
         WHERE ${where} AND l.seq > ? ORDER BY l.seq LIMIT 500`,
          [...params, after],
        ),
      );
      result.push(...rows);
      if (rows.length < 500) return result;
      after = rows.at(-1)!.seq;
    }
  });

  const allChanges = Effect.fnUntraced(function* (): LedgerResult<Change[]> {
    const result: Change[] = [];
    for (let since = 0; ;) {
      const page = yield* changes(since, 500);
      result.push(...page);
      if (page.length < 500) return result;
      since = page.at(-1)!.seq;
    }
  });

  const exportCsv = Effect.fnUntraced(function* (filter: Partial<Filter>): LedgerResult<string> {
    const accountNames = new Map((yield* accounts()).map((a) => [a.id, a.name]));
    const all = yield* categories();
    const categoryName = (id: string | null) => {
      const found = all.find((c) => c.id === id);
      const parent = all.find((c) => c.id === found?.parentId);
      return found ? (parent ? `${parent.name}: ${found.name}` : found.name) : "";
    };
    const owed = new Map((yield* tabs()).map((t) => [t.id, t.name]));
    const rows = [...(yield* matching(filter))];
    const list = (yield* toEntries(rows)).sort((a, b) => (a.bookedOn < b.bookedOn ? -1 : 1));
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
  });

  const exportAll = Effect.fnUntraced(function* (
    workspace: Pick<Workspace, "name" | "kind" | "currency">,
  ): LedgerResult<WorkspaceExport> {
    const rows = [...(yield* matching({}))];
    const list = yield* toEntries(rows);
    return {
      format: "otter-accounting",
      version: 1,
      exportedAt: new Date(now()).toISOString(),
      workspace,
      accounts: yield* accounts(),
      categories: yield* categories(),
      tabs: yield* tabs(),
      entries: list.map((e, i) => ({
        ...e,
        raw: rows[i]!.raw,
        importName: rows[i]!.import_name,
      })),
      changes: [...(yield* allChanges())],
    };
  });

  return {
    matching,
    allChanges,
    exportCsv,
    exportAll,
  };
}
