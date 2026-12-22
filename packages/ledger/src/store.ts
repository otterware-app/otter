/**
 * A workspace's ledger. The lines are facts: what a statement said is never rewritten. What
 * someone decides about a line (its merchant, category, splits, note, tags) is a layer over it,
 * and every change to anything is written to an append-only log, a batch per request: the log is
 * the history of corrections, and undoing a batch writes its reverse as a new one.
 */

import * as Snapshots from "./snapshots.ts";
import * as Effect from "effect/Effect";
import type { LedgerResult, QueryEffect } from "./sql.ts";
import { SqlClient } from "effect/sql/SqlClient";
import * as Rows from "./rows.ts";
import * as Data from "effect/Data";
import type {
  Account,
  Actor,
  Category,
  Change,
  Entry,
  Feed,
  Proof,
  Tab,
  Rule,
  Split,
  amendEntrySchema,
  annotateSchema,
  createAccountSchema,
  createCategorySchema,
  createEntrySchema,
  createProofSchema,
  createRuleSchema,
  entryFilterSchema,
  entryQuerySchema,
  importLineSchema,
  importRequestSchema,
  updateAccountSchema,
  updateCategorySchema,
} from "@otter/contracts/accounting";

export class LedgerError extends Data.TaggedError("LedgerError")<{
  status: number;
  code: string;
  message: string;
}> {
  constructor(status: number, code: string, message: string) {
    super({ status, code, message });
  }
}

export const notFound = (what: string) => new LedgerError(404, "not_found", `${what} isn't there.`);
export const invalid = (message: string) => new LedgerError(400, "invalid", message);
export const conflict = (message: string) => new LedgerError(409, "conflict", message);

export type NewAccount = typeof createAccountSchema.Type;
export type AccountPatch = typeof updateAccountSchema.Type;
export type NewCategory = typeof createCategorySchema.Type;
export type CategoryPatch = typeof updateCategorySchema.Type;
export type NewEntry = typeof createEntrySchema.Type;
export type EntryPatch = typeof amendEntrySchema.Type;
export type Annotation = typeof annotateSchema.Type;
export type Filter = typeof entryFilterSchema.Type;
export type Query = typeof entryQuerySchema.Type;
export type Line = typeof importLineSchema.Type;
export type ImportInput = typeof importRequestSchema.Type;

export type AccountState = Pick<
  Account,
  "name" | "kind" | "currency" | "institution" | "number" | "openingMinor" | "archived"
>;
export type CategoryState = Omit<Category, "id">;
export type LineState = Pick<
  Entry,
  "accountId" | "bookedOn" | "amountMinor" | "description" | "counterparty"
>;
export type LayerState = Pick<
  Entry,
  | "merchant"
  | "categoryId"
  | "splits"
  | "note"
  | "tags"
  | "pairedWith"
  | "ruleId"
  | "proofIds"
  | "proofMark"
  | "tabId"
>;
export type TabState = Pick<Tab, "name" | "kind" | "archived">;
export type ProofState = Pick<
  Proof,
  "name" | "contentType" | "size" | "sha256" | "source" | "origin" | "says"
>;
export type NewProof = typeof createProofSchema.Type;
export type RuleState = Omit<Rule, "id">;
export type NewRule = typeof createRuleSchema.Type;
export type ImportState = { name: string; added: number };

export type Kind = Change["kind"];
export type Recorder = (
  kind: Kind,
  target: string,
  before: unknown,
  after: unknown,
) => QueryEffect<void>;
export type Changed<T> = { data: T; batch: string | null };

export type FeedAccess = Feed & { session: string; remote: string; currency: string };
export type LedgerOptions = { now?: () => number; id?: () => string };

export const squash = (value: string | null) =>
  (value ?? "").toLowerCase().replace(/\s+/g, " ").trim();

/** What makes two statement lines the same line, where the bank gives no id of its own. */
export const fingerprint = (
  line: Pick<Line, "bookedOn" | "amountMinor" | "description" | "counterparty" | "reference">,
) =>
  [
    line.bookedOn,
    line.amountMinor,
    squash(line.description),
    squash(line.counterparty ?? null),
    squash(line.reference ?? null),
  ].join("|");

export function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, v]) => [k, canonical(v)]),
    );
  return value;
}
export const same = (a: unknown, b: unknown) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

export function chunks<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export const SORTS = {
  newest: { column: "l.booked_on", descending: true },
  oldest: { column: "l.booked_on", descending: false },
  highest: { column: "l.amount_minor", descending: true },
  lowest: { column: "l.amount_minor", descending: false },
} as const;

export const ENTRY_COLUMNS =
  "l.seq, l.id, l.account_id, l.booked_on, l.value_on, l.amount_minor, l.currency, l.description, l.counterparty, l.counterparty_account, l.reference, l.source, l.import_id, y.merchant, y.category_id, y.note, y.tags, (SELECT p.id FROM ledger_lines p WHERE p.id = y.paired_with AND p.voided = 0) AS paired_with, (SELECT r.id FROM ledger_rules r WHERE r.id = y.rule_id AND r.removed = 0) AS rule_id, y.proof_mark, (SELECT t.id FROM ledger_tabs t WHERE t.id = y.tab_id AND t.removed = 0) AS tab_id";
export const PROVEN =
  "EXISTS (SELECT 1 FROM ledger_proof_links k JOIN ledger_proofs f ON f.id = k.proof_id AND f.removed = 0 WHERE k.line_id = l.id)";
export const ENTRIES = "ledger_lines l JOIN ledger_layer y ON y.line_id = l.id";
export const NO_SPLITS = "NOT EXISTS (SELECT 1 FROM ledger_splits s WHERE s.line_id = l.id)";
// A transfer while its other side is there: an undone import takes its pairs apart, and back.
export const paired = (layer: string) =>
  `EXISTS (SELECT 1 FROM ledger_lines p WHERE p.id = ${layer}.paired_with AND p.voided = 0)`;
export const PAIRED = paired("y");
export const ON_TAB =
  "EXISTS (SELECT 1 FROM ledger_tabs t WHERE t.id = y.tab_id AND t.removed = 0)";
// Money owed is no spending or income to name, as a transfer isn't.
export const UNCATEGORIZED = `y.category_id IS NULL AND ${NO_SPLITS} AND NOT ${PAIRED} AND NOT ${ON_TAB}`;

/** What a change log's kind is read and put back with, for the kinds a feature of the ledger owns. */
export type KindHandler = {
  state(id: string): QueryEffect<object | null>;
  apply(id: string, state: Rows.Step["before"]): QueryEffect<void>;
};

/**
 * The ledger's rows and their change log: what each kind of thing is (its state), how a state is
 * put back, and `change`, which runs a request's changes as one batch.
 */
export function openStore(options: LedgerOptions = {}) {
  const kinds: Partial<Record<Kind, KindHandler>> = {};
  const now = options.now ?? Date.now;
  const newId = options.id ?? (() => crypto.randomUUID());

  /** Runs a request's changes as one batch, all or nothing. Nothing changed: no batch. */
  function change<T>(
    actor: Actor,
    summary: (data: T) => string,
    work: (record: Recorder, batch: string) => QueryEffect<T>,
    undoes: string | null = null,
  ) {
    return Effect.gen(function* (): LedgerResult<Changed<T>> {
      const sql = yield* SqlClient;
      const batch = newId();
      let count = 0;
      const data = yield* work(
        (kind, target, before, after) =>
          Effect.gen(function* () {
            yield* sql`INSERT INTO ledger_changes (batch, kind, target, before, after) VALUES (${batch}, ${kind}, ${target}, ${before === null ? null : JSON.stringify(before)}, ${after === null ? null : JSON.stringify(after)})`;
            count++;
          }),
        batch,
      );
      if (!count) return { data, batch: null };
      yield* sql`INSERT INTO ledger_batches (id, at, actor_id, actor_name, summary, undoes) VALUES (${batch}, ${now()}, ${actor.id}, ${actor.name}, ${summary(data)}, ${undoes})`;
      return { data, batch };
    });
  }

  const accountState = Effect.fnUntraced(function* (id: string): LedgerResult<AccountState | null> {
    const sql = yield* SqlClient;
    const row = Rows.account(
      yield* sql`SELECT * FROM ledger_accounts WHERE id = ${id} AND removed = 0`,
    )[0];
    return row
      ? {
          name: row.name,
          kind: row.kind,
          currency: row.currency,
          institution: row.institution,
          number: row.number,
          openingMinor: row.opening_minor,
          archived: row.archived === 1,
        }
      : null;
  });

  const applyAccount = Effect.fnUntraced(function* (
    id: string,
    state: AccountState | null,
  ): LedgerResult<void> {
    const sql = yield* SqlClient;
    if (!state) {
      if (
        Rows.exists(
          yield* sql`SELECT 1 FROM ledger_lines WHERE account_id = ${id} AND voided = 0 LIMIT 1`,
        )[0]
      )
        return yield* conflict("The account has entries now.");
      yield* sql`UPDATE ledger_accounts SET removed = 1 WHERE id = ${id}`;
      return;
    }
    yield* sql`INSERT INTO ledger_accounts (id, name, kind, currency, institution, number, opening_minor, archived, position)
       VALUES (${id}, ${state.name}, ${state.kind}, ${state.currency}, ${state.institution}, ${state.number}, ${state.openingMinor}, ${state.archived ? 1 : 0}, (SELECT COALESCE(MAX(position), 0) + 1 FROM ledger_accounts))
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, kind = excluded.kind,
         institution = excluded.institution, number = excluded.number,
         opening_minor = excluded.opening_minor, archived = excluded.archived, removed = 0`;
  });

  const categoryState = Effect.fnUntraced(function* (
    id: string,
  ): LedgerResult<CategoryState | null> {
    const sql = yield* SqlClient;
    const row = Rows.category(
      yield* sql`SELECT * FROM ledger_categories WHERE id = ${id} AND removed = 0`,
    )[0];
    return row
      ? {
          parentId: row.parent_id,
          name: row.name,
          kind: row.kind,
          archived: row.archived === 1,
        }
      : null;
  });

  const applyCategory = Effect.fnUntraced(function* (
    id: string,
    state: CategoryState | null,
  ): LedgerResult<void> {
    const sql = yield* SqlClient;
    if (!state) {
      const used =
        Rows.exists(yield* sql`SELECT 1 FROM ledger_layer WHERE category_id = ${id} LIMIT 1`)[0] ??
        Rows.exists(yield* sql`SELECT 1 FROM ledger_splits WHERE category_id = ${id} LIMIT 1`)[0] ??
        Rows.exists(
          yield* sql`SELECT 1 FROM ledger_categories WHERE parent_id = ${id} AND removed = 0 LIMIT 1`,
        )[0];
      if (used) return yield* conflict("The category is in use now.");
      yield* sql`UPDATE ledger_categories SET removed = 1 WHERE id = ${id}`;
      return;
    }
    yield* sql`INSERT INTO ledger_categories (id, parent_id, name, kind, archived, position)
       VALUES (${id}, ${state.parentId}, ${state.name}, ${state.kind}, ${state.archived ? 1 : 0}, (SELECT COALESCE(MAX(position), 0) + 1 FROM ledger_categories))
       ON CONFLICT (id) DO UPDATE SET parent_id = excluded.parent_id, name = excluded.name,
         kind = excluded.kind, archived = excluded.archived, removed = 0`;
  });

  const lineRow = Effect.fnUntraced(function* (id: string): LedgerResult<Rows.Line | undefined> {
    const sql = yield* SqlClient;
    return Rows.line(yield* sql`SELECT * FROM ledger_lines WHERE id = ${id}`)[0];
  });

  /** A manual entry's own facts; null once it's deleted. A statement's line has no state to set. */
  const lineState = Effect.fnUntraced(function* (id: string): LedgerResult<LineState | null> {
    const row = yield* lineRow(id);
    return row && row.source === "manual" && row.voided === 0
      ? {
          accountId: row.account_id,
          bookedOn: row.booked_on,
          amountMinor: row.amount_minor,
          description: row.description,
          counterparty: row.counterparty,
        }
      : null;
  });

  const applyLine = Effect.fnUntraced(function* (
    id: string,
    state: LineState | null,
  ): LedgerResult<void> {
    const sql = yield* SqlClient;
    if (!state) {
      yield* sql`UPDATE ledger_lines SET voided = 1 WHERE id = ${id} AND source = 'manual'`;
      return;
    }
    const account = yield* accountState(state.accountId);
    if (!account) return yield* conflict("The entry's account is gone.");
    yield* sql`UPDATE ledger_lines SET account_id = ${state.accountId}, booked_on = ${state.bookedOn}, amount_minor = ${state.amountMinor}, currency = ${account.currency},
         description = ${state.description}, counterparty = ${state.counterparty}, fingerprint = ${fingerprint({ ...state, reference: null })}, voided = 0
       WHERE id = ${id} AND source = 'manual'`;
    yield* refreshSearch(id);
  });

  const importState = Effect.fnUntraced(function* (id: string): LedgerResult<ImportState | null> {
    const sql = yield* SqlClient;
    const row = Rows.imported(
      yield* sql`SELECT name, added FROM ledger_imports WHERE id = ${id} AND voided = 0`,
    )[0];
    return row ? { name: row.name, added: row.added } : null;
  });

  const applyImport = Effect.fnUntraced(function* (
    id: string,
    state: ImportState | null,
  ): LedgerResult<void> {
    const sql = yield* SqlClient;
    // Its lines came into the ledger again since it was made: added later, or by an older import
    // that was undone when this one was made and has been brought back. Bringing it back would
    // count them twice. A twin the ledger held when it was made is another line, and no obstacle.
    if (
      state &&
      Rows.exists(
        yield* sql`SELECT 1 FROM ledger_lines mine JOIN ledger_lines other
           ON other.account_id = mine.account_id AND other.voided = 0
           AND (other.fingerprint = mine.fingerprint OR other.external_id = mine.external_id)
         WHERE mine.import_id = ${id} AND mine.voided = 1
           AND (other.seq > mine.seq OR (other.import_id IS NOT NULL AND (
             SELECT was.after FROM ledger_changes was
             WHERE was.kind = 'import' AND was.target = other.import_id
               AND was.seq < (SELECT MIN(made.seq) FROM ledger_changes made
                              WHERE made.kind = 'import' AND made.target = mine.import_id)
             ORDER BY was.seq DESC LIMIT 1) IS NULL))
         LIMIT 1`,
      )[0]
    )
      return yield* conflict("Its lines are in the ledger again since. Undo that import first.");
    const voided = state ? 0 : 1;
    yield* sql`UPDATE ledger_imports SET voided = ${voided} WHERE id = ${id}`;
    yield* sql`UPDATE ledger_lines SET voided = ${voided} WHERE import_id = ${id}`;
  });

  const splitsOf = Effect.fnUntraced(function* (
    ids: readonly string[],
  ): LedgerResult<Map<string, Split[]>> {
    const sql = yield* SqlClient;
    const out = new Map<string, Split[]>();
    for (const some of chunks(ids, 90))
      for (const row of Rows.split(
        yield* sql`SELECT * FROM ledger_splits WHERE line_id IN ${sql.in(some)} ORDER BY line_id, position`,
      )) {
        const list = out.get(row.line_id) ?? [];
        list.push({
          categoryId: row.category_id,
          amountMinor: row.amount_minor,
          note: row.note,
        });
        out.set(row.line_id, list);
      }
    return out;
  });

  const layerState = Effect.fnUntraced(function* (id: string): LedgerResult<LayerState | null> {
    const sql = yield* SqlClient;
    const row = Rows.layer(yield* sql`SELECT * FROM ledger_layer WHERE line_id = ${id}`)[0];
    return row
      ? {
          merchant: row.merchant,
          categoryId: row.category_id,
          splits: (yield* splitsOf([id])).get(id) ?? [],
          note: row.note,
          tags: row.tags,
          pairedWith: row.paired_with,
          ruleId: row.rule_id,
          proofIds: (yield* proofsOf([id])).get(id) ?? [],
          proofMark: row.proof_mark,
          tabId: row.tab_id,
        }
      : null;
  });

  /** Each line's proofs that are still there, oldest first. */
  const proofsOf = Effect.fnUntraced(function* (
    ids: readonly string[],
  ): LedgerResult<Map<string, string[]>> {
    const sql = yield* SqlClient;
    const out = new Map<string, string[]>();
    for (const some of chunks(ids, 90))
      for (const row of Rows.link(
        yield* sql`SELECT k.line_id, k.proof_id FROM ledger_proof_links k
         JOIN ledger_proofs f ON f.id = k.proof_id AND f.removed = 0
         WHERE k.line_id IN ${sql.in(some)} ORDER BY f.added_at, f.rowid`,
      ))
        out.set(row.line_id, [...(out.get(row.line_id) ?? []), row.proof_id]);
    return out;
  });

  const applyLayer = Effect.fnUntraced(function* (
    id: string,
    patch: Partial<LayerState>,
    held?: { layer: LayerState; line: Rows.Detail },
  ): LedgerResult<void> {
    const sql = yield* SqlClient;
    const current = held?.layer ?? (yield* layerState(id));
    if (!current) return yield* conflict("The entry is gone.");
    const next = { ...current, ...patch };
    const line = held?.line ?? (yield* lineRow(id));
    if (!line) return yield* conflict("The entry is gone.");
    yield* sql`UPDATE ledger_layer SET search = ${searchFor(line, next)}, merchant = ${next.merchant}, category_id = ${next.categoryId}, note = ${next.note}, tags = ${JSON.stringify(next.tags)}, paired_with = ${next.pairedWith}, rule_id = ${next.ruleId}, proof_mark = ${next.proofMark}, tab_id = ${next.tabId ?? null} WHERE line_id = ${id}`;
    if (patch.proofIds) {
      yield* sql`DELETE FROM ledger_proof_links WHERE line_id = ${id}`;
      for (const proof of patch.proofIds)
        yield* sql`INSERT OR IGNORE INTO ledger_proof_links (line_id, proof_id) VALUES (${id}, ${proof})`;
    }
    if (patch.splits) {
      yield* sql`DELETE FROM ledger_splits WHERE line_id = ${id}`;
      for (const [position, split] of patch.splits.entries())
        yield* sql`INSERT INTO ledger_splits (line_id, position, category_id, amount_minor, note) VALUES (${id}, ${position}, ${split.categoryId}, ${split.amountMinor}, ${split.note})`;
    }
  });

  const searchText = (
    line: Pick<Line, "description" | "counterparty" | "counterpartyAccount" | "reference">,
    layer: Pick<LayerState, "merchant" | "note" | "tags">,
  ) =>
    squash(
      [
        layer.merchant,
        line.counterparty,
        line.description,
        line.reference,
        line.counterpartyAccount,
        layer.note,
        ...layer.tags,
      ]
        .filter(Boolean)
        .join(" "),
    );

  const searchFor = (
    line: Pick<Rows.Line, "description" | "counterparty" | "counterparty_account" | "reference">,
    layer: LayerState,
  ) =>
    searchText(
      {
        description: line.description,
        counterparty: line.counterparty,
        counterpartyAccount: line.counterparty_account,
        reference: line.reference,
      },
      layer,
    );

  const refreshSearch = Effect.fnUntraced(function* (id: string): LedgerResult<void> {
    const sql = yield* SqlClient;
    const row = yield* lineRow(id);
    const layer = yield* layerState(id);
    if (!row || !layer) return;
    yield* sql`UPDATE ledger_layer SET search = ${searchFor(row, layer)} WHERE line_id = ${id}`;
  });

  function selectLayer(
    layer: Record<string, LayerState[keyof LayerState]>,
    keys: readonly string[] = Object.keys(layer),
  ) {
    return Object.fromEntries(keys.map((k) => [k, layer[k]]));
  }

  const read = Effect.fnUntraced(function* (
    kind: Kind,
    target: string,
    keys?: readonly string[],
  ): LedgerResult<object | null> {
    if (kind === "account") return yield* accountState(target);
    if (kind === "category") return yield* categoryState(target);
    if (kind === "line") return yield* lineState(target);
    if (kind === "import") return yield* importState(target);
    const part = kinds[kind];
    if (part) return yield* part.state(target);
    const layer = yield* layerState(target);
    return layer && selectLayer(layer, keys);
  });

  const apply = Effect.fnUntraced(function* (
    kind: Kind,
    target: string,
    state: Rows.Step["before"],
  ): LedgerResult<void> {
    if (kind === "account") yield* applyAccount(target, Snapshots.account(state));
    else if (kind === "category") yield* applyCategory(target, Snapshots.category(state));
    else if (kind === "line") yield* applyLine(target, Snapshots.line(state));
    else if (kind === "import") yield* applyImport(target, Snapshots.imported(state));
    else if (kinds[kind]) yield* kinds[kind].apply(target, state);
    else yield* applyLayer(target, Snapshots.layer(state));
  });

  const insertLines = Effect.fnUntraced(function* (
    lines: readonly (Line & { id: string })[],
    batch: {
      accountId: string;
      currency: string;
      source: Entry["source"];
      importId: string | null;
      key: string | null;
    },
    layer: Pick<LayerState, "categoryId" | "note">,
  ): LedgerResult<void> {
    const sql = yield* SqlClient;
    // Keep statement order (and therefore seq) while binding a whole group as one value.
    for (const group of chunks(lines, 100)) {
      const facts = group.map((line) => ({
        ...line,
        fingerprint: fingerprint(line),
        raw: line.raw ? JSON.stringify(line.raw) : null,
      }));
      yield* sql`INSERT INTO ledger_lines (id, account_id, booked_on, value_on, amount_minor, currency,
          description, counterparty, counterparty_account, reference, external_id, source,
          import_id, key, fingerprint, raw)
        SELECT value ->> 'id', ${batch.accountId}, value ->> 'bookedOn', value ->> 'valueOn',
          value ->> 'amountMinor', ${batch.currency}, value ->> 'description', value ->> 'counterparty',
          value ->> 'counterpartyAccount', value ->> 'reference', value ->> 'externalId', ${batch.source},
          ${batch.importId}, ${batch.key}, value ->> 'fingerprint', value ->> 'raw'
        FROM json_each(${JSON.stringify(facts)}) ORDER BY key`;
      const layers = group.map((line) => ({
        id: line.id,
        search: searchText(line, { merchant: null, note: layer.note, tags: [] }),
      }));
      yield* sql`INSERT INTO ledger_layer (line_id, category_id, note, search)
        SELECT value ->> 'id', ${layer.categoryId}, ${layer.note}, value ->> 'search'
        FROM json_each(${JSON.stringify(layers)}) ORDER BY key`;
    }
  });

  return {
    now,
    newId,
    kinds,
    change,
    accountState,
    applyAccount,
    categoryState,
    applyCategory,
    lineRow,
    lineState,
    applyLine,
    importState,
    applyImport,
    splitsOf,
    layerState,
    proofsOf,
    applyLayer,
    searchText,
    refreshSearch,
    read,
    selectLayer,
    apply,
    insertLines,
  };
}

export type Store = ReturnType<typeof openStore>;
