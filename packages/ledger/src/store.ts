import * as S from "effect/Schema";
/**
 * A workspace's ledger. The lines are facts: what a statement said is never rewritten. What
 * someone decides about a line (its merchant, category, splits, note, tags) is a layer over it,
 * and every change to anything is written to an append-only log, a batch per request: the log is
 * the history of corrections, and undoing a batch writes its reverse as a new one.
 */
import * as Data from "effect/Data";
import type {
  Account,
  Actor,
  Category,
  Change,
  Entry,
  Feed,
  Proof,
  ProofMark,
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

import { migrate, type Sql, type SqlRow, type SqlValue } from "./sql.ts";

export class LedgerError extends Data.TaggedError("LedgerError")<{
  status: number;
  code: string;
  message: string;
}> {
  constructor(status: number, code: string, message: string) {
    super({ status, code, message });
  }
}

const storedStrings = S.declare(S.is(S.Record(S.String, S.String)));
export const readRaw = S.decodeUnknownSync(S.fromJsonString(storedStrings));
export const readTags = S.decodeUnknownSync(S.fromJsonString(S.mutable(S.Array(S.String))));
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
export type Recorder = (kind: Kind, target: string, before: unknown, after: unknown) => void;
export type Changed<T> = { data: T; batch: string | null };

export type FeedAccess = Feed & { session: string; remote: string; currency: string };
export type LedgerOptions = { now?: () => number; id?: () => string };

export const text = (value: SqlValue | undefined) => (typeof value === "string" ? value : null);
export const int = (value: SqlValue | undefined) => Number(value ?? 0);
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
export type KindHandler = { state(id: string): unknown; apply(id: string, state: unknown): void };

/**
 * The ledger's rows and their change log: what each kind of thing is (its state), how a state is
 * put back, and `change`, which runs a request's changes as one batch.
 */
export function openStore(sql: Sql, options: LedgerOptions = {}) {
  const kinds: Partial<Record<Kind, KindHandler>> = {};
  const now = options.now ?? Date.now;
  const newId = options.id ?? (() => crypto.randomUUID());
  migrate(sql);

  /** Runs a request's changes as one batch, all or nothing. Nothing changed: no batch. */
  function change<T>(
    actor: Actor,
    summary: (data: T) => string,
    work: (record: Recorder, batch: string) => T,
    undoes: string | null = null,
  ): Changed<T> {
    return sql.atomic(() => {
      const batch = newId();
      let count = 0;
      const data = work((kind, target, before, after) => {
        sql.run(
          "INSERT INTO ledger_changes (batch, kind, target, before, after) VALUES (?, ?, ?, ?, ?)",
          batch,
          kind,
          target,
          before === null ? null : JSON.stringify(before),
          after === null ? null : JSON.stringify(after),
        );
        count++;
      }, batch);
      if (!count) return { data, batch: null };
      sql.run(
        "INSERT INTO ledger_batches (id, at, actor_id, actor_name, summary, undoes) VALUES (?, ?, ?, ?, ?, ?)",
        batch,
        now(),
        actor.id,
        actor.name,
        summary(data),
        undoes,
      );
      return { data, batch };
    });
  }

  function accountState(id: string): AccountState | null {
    const row = sql.all("SELECT * FROM ledger_accounts WHERE id = ? AND removed = 0", id)[0];
    return row
      ? {
          name: String(row.name),
          kind: row.kind as Account["kind"],
          currency: String(row.currency),
          institution: text(row.institution),
          number: text(row.number),
          openingMinor: int(row.opening_minor),
          archived: row.archived === 1,
        }
      : null;
  }

  function applyAccount(id: string, state: AccountState | null): void {
    if (!state) {
      if (sql.all("SELECT 1 FROM ledger_lines WHERE account_id = ? AND voided = 0 LIMIT 1", id)[0])
        throw conflict("The account has entries now.");
      sql.run("UPDATE ledger_accounts SET removed = 1 WHERE id = ?", id);
      return;
    }
    sql.run(
      `INSERT INTO ledger_accounts (id, name, kind, currency, institution, number, opening_minor, archived, position)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM ledger_accounts))
       ON CONFLICT (id) DO UPDATE SET name = excluded.name, kind = excluded.kind,
         institution = excluded.institution, number = excluded.number,
         opening_minor = excluded.opening_minor, archived = excluded.archived, removed = 0`,
      id,
      state.name,
      state.kind,
      state.currency,
      state.institution,
      state.number,
      state.openingMinor,
      state.archived ? 1 : 0,
    );
  }

  function categoryState(id: string): CategoryState | null {
    const row = sql.all("SELECT * FROM ledger_categories WHERE id = ? AND removed = 0", id)[0];
    return row
      ? {
          parentId: text(row.parent_id),
          name: String(row.name),
          kind: row.kind as Category["kind"],
          archived: row.archived === 1,
        }
      : null;
  }

  function applyCategory(id: string, state: CategoryState | null): void {
    if (!state) {
      const used =
        sql.all("SELECT 1 FROM ledger_layer WHERE category_id = ? LIMIT 1", id)[0] ??
        sql.all("SELECT 1 FROM ledger_splits WHERE category_id = ? LIMIT 1", id)[0] ??
        sql.all(
          "SELECT 1 FROM ledger_categories WHERE parent_id = ? AND removed = 0 LIMIT 1",
          id,
        )[0];
      if (used) throw conflict("The category is in use now.");
      sql.run("UPDATE ledger_categories SET removed = 1 WHERE id = ?", id);
      return;
    }
    sql.run(
      `INSERT INTO ledger_categories (id, parent_id, name, kind, archived, position)
       VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM ledger_categories))
       ON CONFLICT (id) DO UPDATE SET parent_id = excluded.parent_id, name = excluded.name,
         kind = excluded.kind, archived = excluded.archived, removed = 0`,
      id,
      state.parentId,
      state.name,
      state.kind,
      state.archived ? 1 : 0,
    );
  }

  function lineRow(id: string): SqlRow | undefined {
    return sql.all("SELECT * FROM ledger_lines WHERE id = ?", id)[0];
  }

  /** A manual entry's own facts; null once it's deleted. A statement's line has no state to set. */
  function lineState(id: string): LineState | null {
    const row = lineRow(id);
    return row && row.source === "manual" && row.voided === 0
      ? {
          accountId: String(row.account_id),
          bookedOn: String(row.booked_on),
          amountMinor: int(row.amount_minor),
          description: String(row.description),
          counterparty: text(row.counterparty),
        }
      : null;
  }

  function applyLine(id: string, state: LineState | null): void {
    if (!state) {
      sql.run("UPDATE ledger_lines SET voided = 1 WHERE id = ? AND source = 'manual'", id);
      return;
    }
    const account = accountState(state.accountId);
    if (!account) throw conflict("The entry's account is gone.");
    sql.run(
      `UPDATE ledger_lines SET account_id = ?, booked_on = ?, amount_minor = ?, currency = ?,
         description = ?, counterparty = ?, fingerprint = ?, voided = 0
       WHERE id = ? AND source = 'manual'`,
      state.accountId,
      state.bookedOn,
      state.amountMinor,
      account.currency,
      state.description,
      state.counterparty,
      fingerprint({ ...state, reference: null }),
      id,
    );
    refreshSearch(id);
  }

  function importState(id: string): ImportState | null {
    const row = sql.all(
      "SELECT name, added FROM ledger_imports WHERE id = ? AND voided = 0",
      id,
    )[0];
    return row ? { name: String(row.name), added: int(row.added) } : null;
  }

  function applyImport(id: string, state: ImportState | null): void {
    // Its lines came into the ledger again since it was made: added later, or by an older import
    // that was undone when this one was made and has been brought back. Bringing it back would
    // count them twice. A twin the ledger held when it was made is another line, and no obstacle.
    if (
      state &&
      sql.all(
        `SELECT 1 FROM ledger_lines mine JOIN ledger_lines other
           ON other.account_id = mine.account_id AND other.voided = 0
           AND (other.fingerprint = mine.fingerprint OR other.external_id = mine.external_id)
         WHERE mine.import_id = ? AND mine.voided = 1
           AND (other.seq > mine.seq OR (other.import_id IS NOT NULL AND (
             SELECT was.after FROM ledger_changes was
             WHERE was.kind = 'import' AND was.target = other.import_id
               AND was.seq < (SELECT MIN(made.seq) FROM ledger_changes made
                              WHERE made.kind = 'import' AND made.target = mine.import_id)
             ORDER BY was.seq DESC LIMIT 1) IS NULL))
         LIMIT 1`,
        id,
      )[0]
    )
      throw conflict("Its lines are in the ledger again since. Undo that import first.");
    const voided = state ? 0 : 1;
    sql.run("UPDATE ledger_imports SET voided = ? WHERE id = ?", voided, id);
    sql.run("UPDATE ledger_lines SET voided = ? WHERE import_id = ?", voided, id);
  }

  function splitsOf(ids: readonly string[]): Map<string, Split[]> {
    const out = new Map<string, Split[]>();
    for (const some of chunks(ids, 90))
      for (const row of sql.all(
        `SELECT * FROM ledger_splits WHERE line_id IN (${some.map(() => "?").join(", ")}) ORDER BY line_id, position`,
        ...some,
      )) {
        const list = out.get(String(row.line_id)) ?? [];
        list.push({
          categoryId: text(row.category_id),
          amountMinor: int(row.amount_minor),
          note: String(row.note),
        });
        out.set(String(row.line_id), list);
      }
    return out;
  }

  function layerState(id: string): LayerState | null {
    const row = sql.all("SELECT * FROM ledger_layer WHERE line_id = ?", id)[0];
    return row
      ? {
          merchant: text(row.merchant),
          categoryId: text(row.category_id),
          splits: splitsOf([id]).get(id) ?? [],
          note: String(row.note),
          tags: readTags(String(row.tags)),
          pairedWith: text(row.paired_with),
          ruleId: text(row.rule_id),
          proofIds: proofsOf([id]).get(id) ?? [],
          proofMark: text(row.proof_mark) as ProofMark | null,
          tabId: text(row.tab_id),
        }
      : null;
  }

  /** Each line's proofs that are still there, oldest first. */
  function proofsOf(ids: readonly string[]): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const some of chunks(ids, 90))
      for (const row of sql.all(
        `SELECT k.line_id, k.proof_id FROM ledger_proof_links k
         JOIN ledger_proofs f ON f.id = k.proof_id AND f.removed = 0
         WHERE k.line_id IN (${some.map(() => "?").join(", ")}) ORDER BY f.added_at, f.rowid`,
        ...some,
      ))
        out.set(String(row.line_id), [
          ...(out.get(String(row.line_id)) ?? []),
          String(row.proof_id),
        ]);
    return out;
  }

  function applyLayer(id: string, patch: Partial<LayerState>): void {
    const current = layerState(id);
    if (!current) throw conflict("The entry is gone.");
    const next = { ...current, ...patch };
    sql.run(
      "UPDATE ledger_layer SET merchant = ?, category_id = ?, note = ?, tags = ?, paired_with = ?, rule_id = ?, proof_mark = ?, tab_id = ? WHERE line_id = ?",
      next.merchant,
      next.categoryId,
      next.note,
      JSON.stringify(next.tags),
      next.pairedWith,
      next.ruleId,
      next.proofMark,
      next.tabId ?? null,
      id,
    );
    if (patch.proofIds) {
      sql.run("DELETE FROM ledger_proof_links WHERE line_id = ?", id);
      for (const proof of patch.proofIds)
        sql.run(
          "INSERT OR IGNORE INTO ledger_proof_links (line_id, proof_id) VALUES (?, ?)",
          id,
          proof,
        );
    }
    if (patch.splits) {
      sql.run("DELETE FROM ledger_splits WHERE line_id = ?", id);
      patch.splits.forEach((split, position) =>
        sql.run(
          "INSERT INTO ledger_splits (line_id, position, category_id, amount_minor, note) VALUES (?, ?, ?, ?, ?)",
          id,
          position,
          split.categoryId,
          split.amountMinor,
          split.note,
        ),
      );
    }
    refreshSearch(id);
  }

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

  function refreshSearch(id: string): void {
    const row = lineRow(id);
    const layer = layerState(id);
    if (!row || !layer) return;
    sql.run(
      "UPDATE ledger_layer SET search = ? WHERE line_id = ?",
      searchText(
        {
          description: String(row.description),
          counterparty: text(row.counterparty),
          counterpartyAccount: text(row.counterparty_account),
          reference: text(row.reference),
        },
        layer,
      ),
      id,
    );
  }

  function read(kind: Kind, target: string, keys?: readonly string[]): unknown {
    if (kind === "account") return accountState(target);
    if (kind === "category") return categoryState(target);
    if (kind === "line") return lineState(target);
    if (kind === "import") return importState(target);
    const part = kinds[kind];
    if (part) return part.state(target);
    const layer = layerState(target) as { [key: string]: unknown } | null;
    return layer && Object.fromEntries((keys ?? Object.keys(layer)).map((k) => [k, layer[k]]));
  }

  function apply(kind: Kind, target: string, state: unknown): void {
    if (kind === "account") applyAccount(target, state as AccountState | null);
    else if (kind === "category") applyCategory(target, state as CategoryState | null);
    else if (kind === "line") applyLine(target, state as LineState | null);
    else if (kind === "import") applyImport(target, state as ImportState | null);
    else if (kinds[kind]) kinds[kind].apply(target, state);
    else applyLayer(target, state as Partial<LayerState>);
  }

  function insertLine(
    line: Line & {
      id: string;
      accountId: string;
      currency: string;
      source: Entry["source"];
      importId: string | null;
      key: string | null;
    },
    layer: Pick<LayerState, "categoryId" | "note">,
  ): void {
    sql.run(
      `INSERT INTO ledger_lines (id, account_id, booked_on, value_on, amount_minor, currency,
         description, counterparty, counterparty_account, reference, external_id, source,
         import_id, key, fingerprint, raw)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      line.id,
      line.accountId,
      line.bookedOn,
      line.valueOn,
      line.amountMinor,
      line.currency,
      line.description,
      line.counterparty,
      line.counterpartyAccount,
      line.reference,
      line.externalId,
      line.source,
      line.importId,
      line.key,
      fingerprint(line),
      line.raw ? JSON.stringify(line.raw) : null,
    );
    sql.run(
      "INSERT INTO ledger_layer (line_id, category_id, note, search) VALUES (?, ?, ?, ?)",
      line.id,
      layer.categoryId,
      layer.note,
      searchText(line, { merchant: null, note: layer.note, tags: [] }),
    );
  }

  return {
    sql,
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
    apply,
    insertLine,
  };
}

export type Store = ReturnType<typeof openStore>;
