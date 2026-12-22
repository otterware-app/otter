import type {
  Change,
  CurrencyTotal,
  Entry,
  EntryDetail,
  EntryList,
  ProofMark,
} from "@otter/contracts/accounting";

import type { SqlRow, SqlValue } from "./sql.ts";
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
  int,
  invalid,
  notFound,
  squash,
  text,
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

export function entryQueries(store: Store, entryHistory: (id: string) => Change[]) {
  const { sql, splitsOf, proofsOf } = store;

  function toEntries(rows: readonly SqlRow[]): Entry[] {
    const ids = rows.map((row) => String(row.id));
    const splits = splitsOf(ids);
    const proofs = proofsOf(ids);
    return rows.map((row) => ({
      id: String(row.id),
      accountId: String(row.account_id),
      bookedOn: String(row.booked_on),
      valueOn: text(row.value_on),
      amountMinor: int(row.amount_minor),
      currency: String(row.currency),
      description: String(row.description),
      counterparty: text(row.counterparty),
      counterpartyAccount: text(row.counterparty_account),
      reference: text(row.reference),
      source: row.source as Entry["source"],
      importId: text(row.import_id),
      merchant: text(row.merchant),
      categoryId: text(row.category_id),
      splits: splits.get(String(row.id)) ?? [],
      note: String(row.note),
      tags: JSON.parse(String(row.tags)) as string[],
      pairedWith: text(row.paired_with),
      ruleId: text(row.rule_id),
      proofIds: proofs.get(String(row.id)) ?? [],
      proofMark: text(row.proof_mark) as ProofMark | null,
      tabId: text(row.tab_id),
    }));
  }

  function entriesById(ids: readonly string[]): Map<string, Entry> {
    const found = new Map<string, Entry>();
    for (const some of chunks(ids, 90))
      for (const entry of toEntries(
        sql.all(
          `SELECT ${ENTRY_COLUMNS} FROM ${ENTRIES} WHERE l.voided = 0 AND l.id IN (${some.map(() => "?").join(", ")})`,
          ...some,
        ),
      ))
        found.set(entry.id, entry);
    return found;
  }

  function entryRow(id: string): SqlRow {
    const row = sql.all(
      `SELECT ${ENTRY_COLUMNS}, l.raw, i.name AS import_name FROM ${ENTRIES}
       LEFT JOIN ledger_imports i ON i.id = l.import_id WHERE l.id = ? AND l.voided = 0`,
      id,
    )[0];
    if (!row) throw notFound("The entry");
    return row;
  }

  function singleEntry(id: string): Entry {
    return toEntries([entryRow(id)])[0]!;
  }

  function entry(id: string): EntryDetail {
    const row = entryRow(id);
    return {
      ...toEntries([row])[0]!,
      raw: row.raw === null ? null : (JSON.parse(String(row.raw)) as Record<string, string>),
      importName: text(row.import_name),
      history: entryHistory(id),
    };
  }

  function totals({ cte, where, params }: ReturnType<typeof filterSql>): CurrencyTotal[] {
    return sql
      .all(
        `${cte}SELECT l.currency AS currency, COUNT(*) AS count,
           COALESCE(SUM(CASE WHEN l.amount_minor > 0 AND NOT ${PAIRED} THEN l.amount_minor END), 0) AS in_minor,
           COALESCE(SUM(CASE WHEN l.amount_minor < 0 AND NOT ${PAIRED} THEN l.amount_minor END), 0) AS out_minor,
           COALESCE(SUM(${PAIRED}), 0) AS transfers
         FROM ${ENTRIES} WHERE ${where} GROUP BY l.currency ORDER BY count DESC`,
        ...params,
      )
      .map((row) => ({
        currency: String(row.currency),
        count: int(row.count),
        inMinor: int(row.in_minor),
        outMinor: int(row.out_minor),
        transfers: int(row.transfers),
      }));
  }

  function entries(query: Query): EntryList {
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
        throw invalid("That page is no longer there.");
      const past = descending ? "<" : ">";
      page += ` AND (${column} ${past} ? OR (${column} = ? AND l.seq ${past} ?))`;
      pageParams.push(key, key, seq);
    }
    const rows = sql.all(
      `${cte}SELECT ${ENTRY_COLUMNS} FROM ${ENTRIES} WHERE ${page}
       ORDER BY ${column} ${direction}, l.seq ${direction} LIMIT ?`,
      ...pageParams,
      query.limit + 1,
    );
    const shown = rows.slice(0, query.limit);
    const last = shown.at(-1);
    return {
      data: toEntries(shown),
      pagination: {
        nextCursor:
          rows.length > query.limit && last
            ? `${column === "l.amount_minor" ? last.amount_minor : last.booked_on}~${last.seq}`
            : null,
      },
      totals: totals(filter),
    };
  }

  return { toEntries, entriesById, filterSql, entries, entryRow, singleEntry, entry };
}

export type EntryQueries = ReturnType<typeof entryQueries>;
