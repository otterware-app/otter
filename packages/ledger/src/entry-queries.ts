import * as Effect from "effect/Effect";
import type { LedgerResult, QueryEffect, SqlValue } from "./sql.ts";
import { SqlClient } from "effect/sql/SqlClient";
import * as Rows from "./rows.ts";

import type {
  Change,
  CurrencyTotal,
  Entry,
  EntryDetail,
  EntryList,
} from "@otter/contracts/accounting";

import {
  ENTRIES,
  ENTRY_COLUMNS,
  PAIRED,
  PROVEN,
  SORTS,
  UNCATEGORIZED,
  type Filter,
  type Query,
  type Store,
  chunks,
  invalid,
  notFound,
  squash,
} from "./store.ts";

type Condition = { sql: string; params: SqlValue[] };

const condition = (sql: string, ...params: SqlValue[]): Condition => ({ sql, params });

const when = <T>(value: T | undefined, write: (value: T) => Condition): Condition[] =>
  value === undefined || value === "" ? [] : [write(value)];

const CATEGORY_TREE = `WITH RECURSIVE tree (id) AS (
      SELECT ? UNION ALL
      SELECT c.id FROM ledger_categories c JOIN tree t ON c.parent_id = t.id
    ) `;

const IN_CATEGORY_TREE = `(y.category_id IN (SELECT id FROM tree) OR EXISTS (
         SELECT 1 FROM ledger_splits s WHERE s.line_id = l.id AND s.category_id IN (SELECT id FROM tree)))`;

const PROOF = {
  attached: PROVEN,
  missing: `y.proof_mark = 'missing' AND NOT ${PROVEN}`,
  none: `y.proof_mark IS NULL AND NOT ${PROVEN}`,
};

const MAX_SEARCH_TERMS = 8;

function searchTerms(search = ""): string[] {
  return squash(search).split(" ").filter(Boolean).slice(0, MAX_SEARCH_TERMS);
}

function mentions(term: string): Condition {
  const like = `%${term.replace(/[\\%_]/g, "\\$&")}%`;
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(term)) return condition("y.search LIKE ? ESCAPE '\\'", like);
  const amountMinor = Math.round(Number(term.replace(",", ".")) * 100);
  return condition("(y.search LIKE ? ESCAPE '\\' OR ABS(l.amount_minor) = ?)", like, amountMinor);
}

function filterSql(filter: Partial<Filter>): { cte: string; where: string; params: SqlValue[] } {
  const categoryTree = filter.category === "none" ? "" : filter.category;
  const conditions = [
    condition("l.voided = 0"),
    ...when(filter.category, (category) =>
      category === "none" ? condition(UNCATEGORIZED) : condition(IN_CATEGORY_TREE),
    ),
    ...when(filter.tab, (tab) => condition("y.tab_id = ?", tab)),
    ...when(filter.transfers, (transfers) =>
      condition(transfers === "hide" ? `NOT ${PAIRED}` : PAIRED),
    ),
    ...when(filter.proof, (proof) => condition(PROOF[proof])),
    ...when(filter.account, (account) => condition("l.account_id = ?", account)),
    ...when(filter.from, (from) => condition("l.booked_on >= ?", from)),
    ...when(filter.to, (to) => condition("l.booked_on <= ?", to)),
    ...when(filter.min, (min) => condition("l.amount_minor >= ?", min)),
    ...when(filter.max, (max) => condition("l.amount_minor <= ?", max)),
    ...when(filter.direction, (direction) =>
      condition(`l.amount_minor ${direction === "in" ? ">" : "<"} 0`),
    ),
    ...when(filter.source, (source) => condition("l.source = ?", source)),
    ...when(filter.tag, (tag) =>
      condition("EXISTS (SELECT 1 FROM json_each(y.tags) WHERE value = ?)", tag),
    ),
    ...searchTerms(filter.q).map(mentions),
  ];
  const cteParams = categoryTree ? [categoryTree] : [];
  return {
    cte: categoryTree ? CATEGORY_TREE : "",
    where: conditions.map(({ sql }) => sql).join(" AND "),
    params: [...cteParams, ...conditions.flatMap(({ params }) => params)],
  };
}

export function entryQueries(store: Store, entryHistory: (id: string) => QueryEffect<Change[]>) {
  const { splitsOf, proofsOf } = store;

  const toEntries = Effect.fnUntraced(function* (
    rows: readonly Rows.Entry[],
  ): LedgerResult<Entry[]> {
    const ids = rows.map((row) => row.id);
    const splits = yield* splitsOf(ids);
    const proofs = yield* proofsOf(ids);
    return rows.map((row) => ({
      id: row.id,
      accountId: row.account_id,
      bookedOn: row.booked_on,
      valueOn: row.value_on,
      amountMinor: row.amount_minor,
      currency: row.currency,
      description: row.description,
      counterparty: row.counterparty,
      counterpartyAccount: row.counterparty_account,
      reference: row.reference,
      source: row.source,
      importId: row.import_id,
      merchant: row.merchant,
      categoryId: row.category_id,
      splits: splits.get(row.id) ?? [],
      note: row.note,
      tags: row.tags,
      pairedWith: row.paired_with,
      ruleId: row.rule_id,
      proofIds: proofs.get(row.id) ?? [],
      proofMark: row.proof_mark,
      tabId: row.tab_id,
    }));
  });

  const entriesById = Effect.fnUntraced(function* (
    ids: readonly string[],
  ): LedgerResult<Map<string, Entry>> {
    const sql = yield* SqlClient;
    const found = new Map<string, Entry>();
    for (const some of chunks(ids, 90))
      for (const entry of yield* toEntries(
        Rows.entry(
          yield* sql`SELECT ${sql.literal(ENTRY_COLUMNS)} FROM ${sql.literal(ENTRIES)} WHERE l.voided = 0 AND l.id IN ${sql.in(some)}`,
        ),
      ))
        found.set(entry.id, entry);
    return found;
  });

  const entryRow = Effect.fnUntraced(function* (id: string): LedgerResult<Rows.Detail> {
    const sql = yield* SqlClient;
    const row = Rows.detail(
      yield* sql`SELECT ${sql.literal(ENTRY_COLUMNS)}, l.raw, i.name AS import_name FROM ${sql.literal(ENTRIES)}
       LEFT JOIN ledger_imports i ON i.id = l.import_id WHERE l.id = ${id} AND l.voided = 0`,
    )[0];
    if (!row) return yield* notFound("The entry");
    return row;
  });

  const singleEntry = Effect.fnUntraced(function* (id: string): LedgerResult<Entry> {
    return (yield* toEntries([yield* entryRow(id)]))[0]!;
  });

  const entry = Effect.fnUntraced(function* (id: string): LedgerResult<EntryDetail> {
    const row = yield* entryRow(id);
    return {
      ...(yield* toEntries([row]))[0]!,
      raw: row.raw,
      importName: row.import_name,
      history: yield* entryHistory(id),
    };
  });

  const totals = Effect.fnUntraced(function* ({
    cte,
    where,
    params,
  }: ReturnType<typeof filterSql>): LedgerResult<CurrencyTotal[]> {
    const sql = yield* SqlClient;
    return Rows.totals(
      yield* sql.unsafe(
        `${cte}SELECT l.currency AS currency, COUNT(*) AS count,
           COALESCE(SUM(CASE WHEN l.amount_minor > 0 AND NOT ${PAIRED} THEN l.amount_minor END), 0) AS in_minor,
           COALESCE(SUM(CASE WHEN l.amount_minor < 0 AND NOT ${PAIRED} THEN l.amount_minor END), 0) AS out_minor,
           COALESCE(SUM(${PAIRED}), 0) AS transfers
         FROM ${ENTRIES} WHERE ${where} GROUP BY l.currency ORDER BY count DESC`,
        params,
      ),
    ).map((row) => ({
      currency: row.currency,
      count: row.count,
      inMinor: row.in_minor,
      outMinor: row.out_minor,
      transfers: row.transfers,
    }));
  });

  const entries = Effect.fnUntraced(function* (query: Query): LedgerResult<EntryList> {
    const sql = yield* SqlClient;
    const filter = filterSql(query);
    const { cte, where, params } = filter;
    const { column, descending } = SORTS[query.sort];
    const direction = descending ? "DESC" : "ASC";
    let page = where;
    const pageParams = [...params];
    if (query.cursor) {
      const at = query.cursor.lastIndexOf("~");
      const seq = Number(query.cursor.slice(at + 1));
      const raw = query.cursor.slice(0, at);
      const key = column === "l.amount_minor" ? Number(raw) : raw;
      if (at < 0 || !Number.isInteger(seq) || (typeof key === "number" && !Number.isInteger(key)))
        return yield* invalid("That page is no longer there.");
      const past = descending ? "<" : ">";
      page += ` AND (${column} ${past} ? OR (${column} = ? AND l.seq ${past} ?))`;
      pageParams.push(key, key, seq);
    }
    const rows = Rows.entry(
      yield* sql.unsafe(
        `${cte}SELECT ${ENTRY_COLUMNS} FROM ${ENTRIES} WHERE ${page}
       ORDER BY ${column} ${direction}, l.seq ${direction} LIMIT ?`,
        [...pageParams, query.limit + 1],
      ),
    );
    const shown = rows.slice(0, query.limit);
    const last = shown.at(-1);
    return {
      data: yield* toEntries(shown),
      pagination: {
        nextCursor:
          rows.length > query.limit && last
            ? `${column === "l.amount_minor" ? last.amount_minor : last.booked_on}~${last.seq}`
            : null,
      },
      totals: yield* totals(filter),
    };
  });

  return { toEntries, entriesById, filterSql, entries, entryRow, singleEntry, entry };
}

export type EntryQueries = ReturnType<typeof entryQueries>;
