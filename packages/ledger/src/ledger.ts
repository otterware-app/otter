/**
 * A workspace's ledger. The lines are facts: what a statement said is never rewritten. What
 * someone decides about a line (its merchant, category, splits, note, tags) is a layer over it,
 * and every change to anything is written to an append-only log, a batch per request: the log is
 * the history of corrections, and undoing a batch writes its reverse as a new one.
 */

import type {
  Account,
  Actor,
  Batch,
  Category,
  Change,
  CurrencyTotal,
  Entry,
  EntryDetail,
  EntryList,
  Forecast,
  Feed,
  Import,
  ImportPreview,
  Overview,
  PendingLine,
  Proof,
  ProofMark,
  ProofMatch,
  ProofSays,
  Tab,
  Rule,
  RuleMatch,
  RulePreview,
  Split,
  TransferSuggestion,
  Workspace,
  WorkspaceExport,
  WorkspaceKind,
  amendEntrySchema,
  annotateSchema,
  createAccountSchema,
  createCategorySchema,
  createEntrySchema,
  createProofSchema,
  createTabSchema,
  createRuleSchema,
  entryFilterSchema,
  entryQuerySchema,
  importLineSchema,
  importRequestSchema,
  updateAccountSchema,
  updateCategorySchema,
  updateTabSchema,
} from "@otter/contracts/accounting";
import type { z } from "zod";

import { DEFAULT_CATEGORIES } from "./categories.ts";
import { csv, decimal } from "./csv.ts";
import { project } from "./forecast.ts";
import { meta, migrate, setMeta, type Sql, type SqlRow, type SqlValue } from "./sql.ts";

export class LedgerError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const notFound = (what: string) => new LedgerError(404, "not_found", `${what} isn't there.`);
const invalid = (message: string) => new LedgerError(400, "invalid", message);
const conflict = (message: string) => new LedgerError(409, "conflict", message);

type NewAccount = z.infer<typeof createAccountSchema>;
type AccountPatch = z.infer<typeof updateAccountSchema>;
type NewCategory = z.infer<typeof createCategorySchema>;
type CategoryPatch = z.infer<typeof updateCategorySchema>;
type NewEntry = z.infer<typeof createEntrySchema>;
type EntryPatch = z.infer<typeof amendEntrySchema>;
type Annotation = z.infer<typeof annotateSchema>;
type Filter = z.infer<typeof entryFilterSchema>;
type Query = z.infer<typeof entryQuerySchema>;
type Line = z.infer<typeof importLineSchema>;
type ImportInput = z.infer<typeof importRequestSchema>;

type AccountState = Pick<
  Account,
  "name" | "kind" | "currency" | "institution" | "number" | "openingMinor" | "archived"
>;
type CategoryState = Omit<Category, "id">;
type LineState = Pick<
  Entry,
  "accountId" | "bookedOn" | "amountMinor" | "description" | "counterparty"
>;
type LayerState = Pick<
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
type TabState = Pick<Tab, "name" | "kind" | "archived">;
type ProofState = Pick<
  Proof,
  "name" | "contentType" | "size" | "sha256" | "source" | "origin" | "says"
>;
type NewProof = z.infer<typeof createProofSchema>;
type RuleState = Omit<Rule, "id">;
type NewRule = z.infer<typeof createRuleSchema>;
type ImportState = { name: string; added: number };

type Kind = Change["kind"];
type Recorder = (kind: Kind, target: string, before: unknown, after: unknown) => void;
export type Changed<T> = { data: T; batch: string | null };

export type FeedAccess = Feed & { session: string; remote: string; currency: string };
export type LedgerOptions = { now?: () => number; id?: () => string };
export type Ledger = ReturnType<typeof openLedger>;

const text = (value: SqlValue | undefined) => (typeof value === "string" ? value : null);
const int = (value: SqlValue | undefined) => Number(value ?? 0);
const squash = (value: string | null) => (value ?? "").toLowerCase().replace(/\s+/g, " ").trim();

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

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, v]) => [k, canonical(v)]),
    );
  return value;
}
const same = (a: unknown, b: unknown) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

function chunks<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

const SORTS = {
  newest: { column: "l.booked_on", descending: true },
  oldest: { column: "l.booked_on", descending: false },
  highest: { column: "l.amount_minor", descending: true },
  lowest: { column: "l.amount_minor", descending: false },
} as const;

const ENTRY_COLUMNS =
  "l.seq, l.id, l.account_id, l.booked_on, l.value_on, l.amount_minor, l.currency, l.description, l.counterparty, l.counterparty_account, l.reference, l.source, l.import_id, y.merchant, y.category_id, y.note, y.tags, (SELECT p.id FROM ledger_lines p WHERE p.id = y.paired_with AND p.voided = 0) AS paired_with, (SELECT r.id FROM ledger_rules r WHERE r.id = y.rule_id AND r.removed = 0) AS rule_id, y.proof_mark, (SELECT t.id FROM ledger_tabs t WHERE t.id = y.tab_id AND t.removed = 0) AS tab_id";
const PROVEN =
  "EXISTS (SELECT 1 FROM ledger_proof_links k JOIN ledger_proofs f ON f.id = k.proof_id AND f.removed = 0 WHERE k.line_id = l.id)";
const ENTRIES = "ledger_lines l JOIN ledger_layer y ON y.line_id = l.id";
const NO_SPLITS = "NOT EXISTS (SELECT 1 FROM ledger_splits s WHERE s.line_id = l.id)";
// A transfer while its other side is there: an undone import takes its pairs apart, and back.
const paired = (layer: string) =>
  `EXISTS (SELECT 1 FROM ledger_lines p WHERE p.id = ${layer}.paired_with AND p.voided = 0)`;
const PAIRED = paired("y");
const ON_TAB = "EXISTS (SELECT 1 FROM ledger_tabs t WHERE t.id = y.tab_id AND t.removed = 0)";
// Money owed is no spending or income to name, as a transfer isn't.
const UNCATEGORIZED = `y.category_id IS NULL AND ${NO_SPLITS} AND NOT ${PAIRED} AND NOT ${ON_TAB}`;

export function openLedger(sql: Sql, options: LedgerOptions = {}) {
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
          tags: JSON.parse(String(row.tags)) as string[],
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
    if (kind === "rule") return ruleState(target);
    if (kind === "proof") return proofState(target);
    if (kind === "recurring") return recurringState(target);
    if (kind === "tab") return tabState(target);
    const layer = layerState(target) as { [key: string]: unknown } | null;
    return layer && Object.fromEntries((keys ?? Object.keys(layer)).map((k) => [k, layer[k]]));
  }

  function apply(kind: Kind, target: string, state: unknown): void {
    if (kind === "account") applyAccount(target, state as AccountState | null);
    else if (kind === "category") applyCategory(target, state as CategoryState | null);
    else if (kind === "line") applyLine(target, state as LineState | null);
    else if (kind === "import") applyImport(target, state as ImportState | null);
    else if (kind === "rule") applyRule(target, state as RuleState | null);
    else if (kind === "proof") applyProof(target, state as ProofState | null);
    else if (kind === "recurring")
      applyRecurring(target, state as ReturnType<typeof recurringState>);
    else if (kind === "tab") applyTab(target, state as TabState | null);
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

  function toAccount(row: SqlRow): Account {
    return {
      id: String(row.id),
      name: String(row.name),
      kind: row.kind as Account["kind"],
      currency: String(row.currency),
      institution: text(row.institution),
      number: text(row.number),
      openingMinor: int(row.opening_minor),
      archived: row.archived === 1,
      balanceMinor: int(row.opening_minor) + int(row.total),
      entryCount: int(row.entries),
      lastBookedOn: text(row.last),
    };
  }

  function accounts(): Account[] {
    return sql
      .all(
        `SELECT a.*, t.total, t.entries, t.last FROM ledger_accounts a
         LEFT JOIN (
           SELECT account_id, SUM(amount_minor) AS total, COUNT(*) AS entries, MAX(booked_on) AS last
           FROM ledger_lines WHERE voided = 0 GROUP BY account_id
         ) t ON t.account_id = a.id
         WHERE a.removed = 0 ORDER BY a.archived, a.position`,
      )
      .map(toAccount);
  }

  const account = (id: string) => {
    const found = accounts().find((a) => a.id === id);
    if (!found) throw notFound("The account");
    return found;
  };

  function createAccount(actor: Actor, input: NewAccount): Changed<Account> {
    return change(
      actor,
      (a) => `Added the account ${a.name}`,
      (record) => {
        const id = newId();
        const state: AccountState = { ...input, archived: false };
        applyAccount(id, state);
        record("account", id, null, state);
        return account(id);
      },
    );
  }

  function updateAccount(actor: Actor, id: string, patch: AccountPatch): Changed<Account> {
    const before = accountState(id);
    if (!before) throw notFound("The account");
    const after = { ...before, ...patch };
    return change(
      actor,
      () =>
        patch.archived === undefined || patch.archived === before.archived
          ? `Edited the account ${after.name}`
          : `${patch.archived ? "Archived" : "Restored"} the account ${after.name}`,
      (record) => {
        if (same(before, after)) return account(id);
        applyAccount(id, after);
        record("account", id, before, after);
        return account(id);
      },
    );
  }

  function categories(): Category[] {
    return sql
      .all("SELECT * FROM ledger_categories WHERE removed = 0 ORDER BY archived, position")
      .map((row) => ({
        id: String(row.id),
        parentId: text(row.parent_id),
        name: String(row.name),
        kind: row.kind as Category["kind"],
        archived: row.archived === 1,
      }));
  }

  const category = (id: string) => {
    const found = categoryState(id);
    if (!found) throw notFound("The category");
    return { id, ...found };
  };

  /** Two levels: a category, and its subcategories, which are its kind. */
  function parentOf(parentId: string | null, self?: string): CategoryState | null {
    if (!parentId) return null;
    const parent = categoryState(parentId);
    if (!parent || parentId === self) throw invalid("Choose another parent category.");
    if (parent.parentId) throw invalid("A subcategory can't have subcategories of its own.");
    return parent;
  }

  function createCategory(actor: Actor, input: NewCategory): Changed<Category> {
    const parent = parentOf(input.parentId);
    return change(
      actor,
      (c) => `Added the category ${c.name}`,
      (record) => {
        const id = newId();
        const state: CategoryState = {
          parentId: input.parentId,
          name: input.name,
          kind: parent?.kind ?? input.kind,
          archived: false,
        };
        applyCategory(id, state);
        record("category", id, null, state);
        return { id, ...state };
      },
    );
  }

  function updateCategory(actor: Actor, id: string, patch: CategoryPatch): Changed<Category> {
    const before = categoryState(id);
    if (!before) throw notFound("The category");
    const after = { ...before, ...patch };
    if (patch.parentId !== undefined && patch.parentId !== before.parentId) {
      const parent = parentOf(patch.parentId, id);
      if (
        parent &&
        sql.all(
          "SELECT 1 FROM ledger_categories WHERE parent_id = ? AND removed = 0 LIMIT 1",
          id,
        )[0]
      )
        throw invalid("A category with subcategories can't become one.");
      if (parent) after.kind = parent.kind;
    }
    return change(
      actor,
      () => `Edited the category ${after.name}`,
      (record) => {
        if (same(before, after)) return { id, ...before };
        applyCategory(id, after);
        record("category", id, before, after);
        return { id, ...after };
      },
    );
  }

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

  function createTab(actor: Actor, input: z.infer<typeof createTabSchema>): Changed<Tab> {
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

  function updateTab(
    actor: Actor,
    id: string,
    patch: z.infer<typeof updateTabSchema>,
  ): Changed<Tab> {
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

  /** A new workspace's categories, once. */
  function seed(kind: WorkspaceKind): void {
    if (meta(sql, "seeded")) return;
    sql.atomic(() => {
      for (const top of DEFAULT_CATEGORIES[kind]) {
        const id = newId();
        applyCategory(id, { parentId: null, name: top.name, kind: top.kind, archived: false });
        for (const name of top.children ?? [])
          applyCategory(newId(), { parentId: id, name, kind: top.kind, archived: false });
      }
      setMeta(sql, "seeded", "1");
    });
  }

  function toEntries(rows: readonly SqlRow[]): Entry[] {
    const splits = splitsOf(rows.map((row) => String(row.id)));
    const proofs = proofsOf(rows.map((row) => String(row.id)));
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

  function filterSql(filter: Partial<Filter>): { cte: string; where: string; params: SqlValue[] } {
    const where = ["l.voided = 0"];
    const params: SqlValue[] = [];
    let cte = "";
    // Bound first: its `?` comes before the WHERE's in the statement.
    if (filter.category && filter.category !== "none") {
      cte = `WITH RECURSIVE tree (id) AS (
        SELECT ? UNION ALL
        SELECT c.id FROM ledger_categories c JOIN tree t ON c.parent_id = t.id
      ) `;
      params.push(filter.category);
      where.push(
        `(y.category_id IN (SELECT id FROM tree) OR EXISTS (
           SELECT 1 FROM ledger_splits s WHERE s.line_id = l.id AND s.category_id IN (SELECT id FROM tree)))`,
      );
    }
    if (filter.category === "none") where.push(UNCATEGORIZED);
    if (filter.tab) {
      where.push("y.tab_id = ?");
      params.push(filter.tab);
    }
    if (filter.transfers) where.push(`${filter.transfers === "hide" ? "NOT " : ""}${PAIRED}`);
    if (filter.proof === "attached") where.push(PROVEN);
    if (filter.proof === "missing") where.push(`y.proof_mark = 'missing' AND NOT ${PROVEN}`);
    if (filter.proof === "none") where.push(`y.proof_mark IS NULL AND NOT ${PROVEN}`);
    const add = (condition: string, ...values: SqlValue[]) => {
      where.push(condition);
      params.push(...values);
    };
    if (filter.account) add("l.account_id = ?", filter.account);
    if (filter.from) add("l.booked_on >= ?", filter.from);
    if (filter.to) add("l.booked_on <= ?", filter.to);
    if (filter.min !== undefined) add("l.amount_minor >= ?", filter.min);
    if (filter.max !== undefined) add("l.amount_minor <= ?", filter.max);
    if (filter.direction) where.push(`l.amount_minor ${filter.direction === "in" ? ">" : "<"} 0`);
    if (filter.source) add("l.source = ?", filter.source);
    if (filter.tag) add("EXISTS (SELECT 1 FROM json_each(y.tags) WHERE value = ?)", filter.tag);
    for (const term of squash(filter.q ?? "")
      .split(" ")
      .filter(Boolean)
      .slice(0, 8)) {
      const like = `%${term.replace(/[\\%_]/g, "\\$&")}%`;
      const amount = /^\d+(?:[.,]\d{1,2})?$/.test(term)
        ? Math.round(Number(term.replace(",", ".")) * 100)
        : null;
      if (amount === null) add("y.search LIKE ? ESCAPE '\\'", like);
      else add("(y.search LIKE ? ESCAPE '\\' OR ABS(l.amount_minor) = ?)", like, amount);
    }
    return { cte, where: where.join(" AND "), params };
  }

  function totals(filter: Partial<Filter>): CurrencyTotal[] {
    const { cte, where, params } = filterSql(filter);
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
    const { cte, where, params } = filterSql(query);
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
      totals: totals(query),
    };
  }

  function toChange(row: SqlRow): Change {
    return {
      seq: int(row.seq),
      batch: String(row.batch),
      at: new Date(int(row.at)).toISOString(),
      actor: { id: String(row.actor_id), name: String(row.actor_name) },
      kind: row.kind as Kind,
      target: String(row.target),
      before: row.before === null ? null : JSON.parse(String(row.before)),
      after: row.after === null ? null : JSON.parse(String(row.after)),
      undoes: text(row.undoes),
    };
  }

  const CHANGES =
    "SELECT c.*, b.at, b.actor_id, b.actor_name, b.undoes FROM ledger_changes c JOIN ledger_batches b ON b.id = c.batch";

  /** The log from `since` on: what another device, a webhook or an audit reads. */
  function changes(since: number, limit: number): Change[] {
    return sql.all(`${CHANGES} WHERE c.seq > ? ORDER BY c.seq LIMIT ?`, since, limit).map(toChange);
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

  function entryRow(id: string): SqlRow {
    const row = sql.all(
      `SELECT ${ENTRY_COLUMNS}, l.raw, i.name AS import_name FROM ${ENTRIES}
       LEFT JOIN ledger_imports i ON i.id = l.import_id WHERE l.id = ? AND l.voided = 0`,
      id,
    )[0];
    if (!row) throw notFound("The entry");
    return row;
  }

  function entry(id: string): EntryDetail {
    const row = entryRow(id);
    return {
      ...toEntries([row])[0]!,
      raw: row.raw === null ? null : (JSON.parse(String(row.raw)) as Record<string, string>),
      importName: text(row.import_name),
      history: sql.all(`${CHANGES} WHERE c.target = ? ORDER BY c.seq DESC`, id).map(toChange),
    };
  }

  function usable(accountId: string): AccountState {
    const found = accountState(accountId);
    if (!found) throw notFound("The account");
    if (found.archived) throw invalid(`${found.name} is archived.`);
    return found;
  }

  function createEntry(actor: Actor, input: NewEntry): Changed<Entry> {
    const sent = sql.all("SELECT id FROM ledger_lines WHERE key = ?", input.key)[0];
    if (sent) return { data: toEntries([entryRow(String(sent.id))])[0]!, batch: null };
    const { currency } = usable(input.accountId);
    if (input.categoryId) category(input.categoryId);
    return change(
      actor,
      () => "Added an entry",
      (record) => {
        const id = newId();
        insertLine(
          {
            id,
            accountId: input.accountId,
            currency,
            bookedOn: input.bookedOn,
            valueOn: null,
            amountMinor: input.amountMinor,
            description: input.description,
            counterparty: input.counterparty,
            counterpartyAccount: null,
            reference: null,
            externalId: null,
            raw: null,
            source: "manual",
            importId: null,
            key: input.key,
          },
          { categoryId: input.categoryId, note: input.note },
        );
        record("line", id, null, lineState(id));
        runRules(record, " AND l.id = ?", id);
        return toEntries([entryRow(id)])[0]!;
      },
    );
  }

  function manual(id: string): LineState {
    const row = lineRow(id);
    if (!row || row.voided !== 0) throw notFound("The entry");
    if (row.source !== "manual")
      throw invalid("A line from a statement stays as the bank stated it.");
    return lineState(id)!;
  }

  function amendEntry(actor: Actor, id: string, patch: EntryPatch): Changed<Entry> {
    const before = manual(id);
    const after = { ...before, ...patch };
    if (after.accountId !== before.accountId) usable(after.accountId);
    return change(
      actor,
      () => "Edited an entry",
      (record) => {
        if (same(before, after)) return toEntries([entryRow(id)])[0]!;
        applyLine(id, after);
        record("line", id, before, after);
        const splits = layerState(id)!.splits;
        // Parts that no longer add up to the amount aren't its parts.
        if (after.amountMinor !== before.amountMinor && splits.length) {
          applyLayer(id, { splits: [] });
          record("layer", id, { splits }, { splits: [] });
        }
        return toEntries([entryRow(id)])[0]!;
      },
    );
  }

  function removeEntry(actor: Actor, id: string): Changed<null> {
    const before = manual(id);
    return change(
      actor,
      () => "Deleted an entry",
      (record) => {
        const other = toEntries([entryRow(id)])[0]!.pairedWith;
        // Its transfer's other side is an entry of its own again.
        if (other) setPair(record, id, null, other, null);
        applyLine(id, null);
        record("line", id, before, null);
        return null;
      },
    );
  }

  function proofState(id: string): ProofState | null {
    const row = sql.all("SELECT * FROM ledger_proofs WHERE id = ? AND removed = 0", id)[0];
    return row
      ? {
          name: String(row.name),
          contentType: String(row.content_type),
          size: int(row.size),
          sha256: String(row.sha256),
          source: row.source as Proof["source"],
          origin: row.origin === null ? null : (JSON.parse(String(row.origin)) as Proof["origin"]),
          says: saysOf(row),
        }
      : null;
  }

  const saysOf = (row: SqlRow): ProofSays | null =>
    row.amount_minor === null
      ? null
      : {
          amountMinor: int(row.amount_minor),
          currency: String(row.currency),
          issuedOn: text(row.issued_on),
          merchant: text(row.merchant),
        };

  /** A removed proof keeps what it said, for when it comes back. */
  function applyProof(id: string, state: ProofState | null): void {
    if (!state) return void sql.run("UPDATE ledger_proofs SET removed = 1 WHERE id = ?", id);
    const says = state.says ?? null;
    sql.run(
      "UPDATE ledger_proofs SET removed = 0, amount_minor = ?, currency = ?, issued_on = ?, merchant = ? WHERE id = ?",
      says?.amountMinor ?? null,
      says?.currency ?? null,
      says?.issuedOn ?? null,
      says?.merchant ?? null,
      id,
    );
  }

  const PROOFS = `SELECT f.*, (SELECT COUNT(*) FROM ledger_proof_links k JOIN ledger_lines l ON l.id = k.line_id AND l.voided = 0
    WHERE k.proof_id = f.id) AS entries FROM ledger_proofs f WHERE f.removed = 0`;

  function toProof(row: SqlRow): Proof {
    return {
      id: String(row.id),
      name: String(row.name),
      contentType: String(row.content_type),
      size: int(row.size),
      sha256: String(row.sha256),
      addedAt: new Date(int(row.added_at)).toISOString(),
      addedBy: { id: String(row.actor_id), name: String(row.actor_name) },
      source: row.source as Proof["source"],
      origin: row.origin === null ? null : (JSON.parse(String(row.origin)) as Proof["origin"]),
      entries: int(row.entries),
      says: saysOf(row),
    };
  }

  /** The workspace's proofs, newest first. `unmatched`: those attached to no entry yet. */
  function proofs(unmatched = false): Proof[] {
    return sql
      .all(`${PROOFS} ORDER BY f.added_at DESC, f.rowid DESC LIMIT 500`)
      .map(toProof)
      .filter((proof) => !unmatched || proof.entries === 0);
  }

  function proof(id: string): Proof {
    const row = sql.all(`${PROOFS} AND f.id = ?`, id)[0];
    if (!row) throw notFound("The proof");
    return toProof(row);
  }

  function attach(record: Recorder, entryId: string, proofId: string): void {
    entryRow(entryId);
    const before = read("layer", entryId, ["proofIds", "proofMark"]) as Pick<
      LayerState,
      "proofIds" | "proofMark"
    >;
    if (before.proofIds.includes(proofId)) return;
    const after = { proofIds: [...before.proofIds, proofId], proofMark: null };
    applyLayer(entryId, after);
    record("layer", entryId, before, after);
  }

  /**
   * Keeps a proof whose bytes are already kept. The same bytes again are the same proof: nothing
   * is added, and it is only attached where it's asked to be.
   */
  function addProof(actor: Actor, input: NewProof): Changed<Proof> {
    const known = sql.all("SELECT * FROM ledger_proofs WHERE sha256 = ?", input.sha256)[0];
    const id = known ? String(known.id) : newId();
    const state: ProofState = {
      name: input.name,
      contentType: input.contentType,
      size: input.size,
      sha256: input.sha256,
      source: input.source,
      origin: input.origin,
      says: known ? saysOf(known) : null,
    };
    return change(
      actor,
      () => `Added the proof ${input.name}`,
      (record) => {
        if (!known)
          sql.run(
            `INSERT INTO ledger_proofs (id, name, content_type, size, sha256, added_at, actor_id, actor_name, source, origin)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            id,
            state.name,
            state.contentType,
            state.size,
            state.sha256,
            now(),
            actor.id,
            actor.name,
            state.source,
            state.origin ? JSON.stringify(state.origin) : null,
          );
        if (!known || known.removed === 1) {
          applyProof(id, state);
          record("proof", id, null, proofState(id));
        }
        if (input.entryId) attach(record, input.entryId, id);
        return proof(id);
      },
    );
  }

  /** The proof goes from the workspace and from every entry it was on. Its bytes stay until then purged. */
  function removeProof(actor: Actor, id: string): Changed<null> {
    const before = proofState(id);
    if (!before) throw notFound("The proof");
    return change(
      actor,
      () => `Removed the proof ${before.name}`,
      (record) => {
        for (const row of sql.all(
          "SELECT line_id FROM ledger_proof_links WHERE proof_id = ?",
          id,
        )) {
          const line = String(row.line_id);
          const was = read("layer", line, ["proofIds"]) as Pick<LayerState, "proofIds">;
          const left = { proofIds: was.proofIds.filter((p) => p !== id) };
          applyLayer(line, left);
          record("layer", line, was, left);
        }
        applyProof(id, null);
        record("proof", id, before, null);
        return null;
      },
    );
  }

  /** Notes what a proof says, or that nothing is known of it after all. */
  function describeProof(actor: Actor, id: string, says: ProofSays | null): Changed<Proof> {
    const before = proofState(id);
    if (!before) throw notFound("The proof");
    return change(
      actor,
      () => (says ? `Read the proof ${before.name}` : `Cleared what ${before.name} says`),
      (record) => {
        const after = { ...before, says };
        applyProof(id, after);
        record("proof", id, before, after);
        return proof(id);
      },
    );
  }

  /**
   * For each waiting proof that has been read, the entry it looks to be for: the same amount in
   * its currency, booked from a week before the day on it to two months after (an invoice is paid
   * later), with no proof yet and none refused. Where several fit, the one that names its
   * merchant. Only where that leaves one entry, and no other proof wants it.
   */
  function proofMatches(): ProofMatch[] {
    const waiting = proofs(true)
      .filter((p) => p.says)
      .slice(0, 200);
    const wanted = new Map<string, Proof[]>();
    const entryOf = new Map<string, string>();
    for (const waits of waiting) {
      const says = waits.says!;
      const day = says.issuedOn ?? waits.addedAt.slice(0, 10);
      const rows = sql.all(
        `SELECT l.id, y.search FROM ${ENTRIES}
         WHERE l.voided = 0 AND l.currency = ? AND l.amount_minor IN (?, ?)
           AND l.booked_on BETWEEN date(?, ?) AND date(?, ?)
           AND y.proof_mark IS NOT 'not_required' AND NOT ${PROVEN} AND NOT ${PAIRED}
         ORDER BY l.amount_minor, l.booked_on LIMIT 20`,
        says.currency,
        -says.amountMinor,
        says.amountMinor,
        day,
        says.issuedOn ? "-7 days" : "-60 days",
        day,
        says.issuedOn ? "+60 days" : "+7 days",
      );
      const words = squash(says.merchant)
        .split(/[^\p{L}\p{N}]+/u)
        .filter((word) => word.length > 2);
      const named = rows.filter((row) => words.some((word) => String(row.search).includes(word)));
      const found = rows.length === 1 ? rows : named.length === 1 ? named : [];
      if (!found.length) continue;
      const entry = String(found[0]!.id);
      entryOf.set(waits.id, entry);
      wanted.set(entry, [...(wanted.get(entry) ?? []), waits]);
    }
    const sure = waiting.filter((p) => wanted.get(entryOf.get(p.id) ?? "")?.length === 1);
    const found = entriesById(sure.map((p) => entryOf.get(p.id)!));
    return sure.map((p) => ({ proof: p, entry: found.get(entryOf.get(p.id)!)! }));
  }

  /** Puts each proof on its entry, as one change. */
  function matchProofs(
    actor: Actor,
    pairs: readonly (readonly [proof: string, entry: string])[],
  ): Changed<{ matched: number }> {
    for (const [proofId] of pairs) if (!proofState(proofId)) throw notFound("The proof");
    return change(
      actor,
      () => (pairs.length === 1 ? "Matched a receipt" : `Matched ${pairs.length} receipts`),
      (record) => {
        for (const [proofId, entryId] of pairs) attach(record, entryId, proofId);
        return { matched: pairs.length };
      },
    );
  }

  function toFeed(row: SqlRow): Feed {
    return {
      id: String(row.id),
      accountId: String(row.account_id),
      bank: { name: String(row.bank_name), country: String(row.bank_country) },
      status: row.status as Feed["status"],
      error: text(row.error),
      lastSyncedAt:
        row.last_synced_at === null ? null : new Date(int(row.last_synced_at)).toISOString(),
      validUntil: new Date(int(row.valid_until)).toISOString(),
      historyFrom: text(row.history_from),
      pending: JSON.parse(String(row.pending)) as PendingLine[],
    };
  }

  function feeds(): Feed[] {
    return sql.all("SELECT * FROM ledger_feeds ORDER BY rowid").map(toFeed);
  }

  /** What a sync needs of a connection: the provider's names for it, never sent to the app. */
  function feedAccess(id: string): FeedAccess | null {
    const row = sql.all("SELECT * FROM ledger_feeds WHERE id = ?", id)[0];
    return row
      ? {
          ...toFeed(row),
          session: String(row.session),
          remote: String(row.remote),
          currency: accountState(String(row.account_id))?.currency ?? "EUR",
        }
      : null;
  }

  /** A consent given: the bank account feeds this ledger account. Given again, it replaces the last. */
  function saveFeed(input: {
    accountId: string;
    bank: Feed["bank"];
    session: string;
    remote: string;
    remoteHash: string;
    validUntil: number;
  }): Feed {
    usable(input.accountId);
    const id = newId();
    sql.run(
      `INSERT INTO ledger_feeds (id, account_id, bank_name, bank_country, session, remote, remote_hash, valid_until, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'connected')
       ON CONFLICT (remote_hash) DO UPDATE SET account_id = excluded.account_id, session = excluded.session,
         remote = excluded.remote, valid_until = excluded.valid_until, status = 'connected', error = NULL`,
      id,
      input.accountId,
      input.bank.name,
      input.bank.country,
      input.session,
      input.remote,
      input.remoteHash,
      input.validUntil,
    );
    return toFeed(
      sql.all("SELECT * FROM ledger_feeds WHERE remote_hash = ?", input.remoteHash)[0]!,
    );
  }

  function feedSynced(
    id: string,
    result:
      | { at: number; pending: PendingLine[]; historyFrom: string | null }
      | { at: number; error: string; expired: boolean },
  ): void {
    if ("error" in result)
      sql.run(
        "UPDATE ledger_feeds SET status = ?, error = ? WHERE id = ?",
        result.expired ? "expired" : "failed",
        result.error,
        id,
      );
    else
      sql.run(
        `UPDATE ledger_feeds SET status = 'connected', error = NULL, last_synced_at = ?, pending = ?,
           history_from = COALESCE(MIN(history_from, ?), history_from, ?) WHERE id = ?`,
        result.at,
        JSON.stringify(result.pending),
        result.historyFrom,
        result.historyFrom,
        id,
      );
  }

  function removeFeed(id: string): void {
    sql.run("DELETE FROM ledger_feeds WHERE id = ?", id);
  }

  /** The account a bank account is, by its number, however either writes it. */
  function accountByNumber(number: string): string | null {
    const plain = (value: string | null) => (value ?? "").replace(/\W/g, "").toUpperCase();
    return (
      accounts().find((a) => !a.archived && a.number && plain(a.number) === plain(number))?.id ??
      null
    );
  }

  function ruleState(id: string): RuleState | null {
    const row = sql.all(
      "SELECT match, effect FROM ledger_rules WHERE id = ? AND removed = 0",
      id,
    )[0];
    return row
      ? {
          match: JSON.parse(String(row.match)) as RuleMatch,
          set: JSON.parse(String(row.effect)) as Rule["set"],
        }
      : null;
  }

  function applyRule(id: string, state: RuleState | null): void {
    if (!state) {
      sql.run("UPDATE ledger_rules SET removed = 1 WHERE id = ?", id);
      return;
    }
    sql.run(
      `INSERT INTO ledger_rules (id, match, effect, position)
       VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM ledger_rules))
       ON CONFLICT (id) DO UPDATE SET match = excluded.match, effect = excluded.effect, removed = 0`,
      id,
      JSON.stringify(state.match),
      JSON.stringify(state.set),
    );
  }

  function rules(): Rule[] {
    return sql.all("SELECT * FROM ledger_rules WHERE removed = 0 ORDER BY position").map((row) => ({
      id: String(row.id),
      match: JSON.parse(String(row.match)) as RuleMatch,
      set: JSON.parse(String(row.effect)) as Rule["set"],
    }));
  }

  /** The entries a rule is for: the bank's own words hold its text, whatever their case. */
  function matchSql(match: RuleMatch): { where: string; params: SqlValue[] } {
    const like = `%${match.text.replace(/[\\%_]/g, "\\$&")}%`;
    const where = [
      "l.voided = 0",
      "(l.description LIKE ? ESCAPE '\\' OR l.counterparty LIKE ? ESCAPE '\\')",
    ];
    const params: SqlValue[] = [like, like];
    if (match.account) {
      where.push("l.account_id = ?");
      params.push(match.account);
    }
    if (match.direction) where.push(`l.amount_minor ${match.direction === "in" ? ">" : "<"} 0`);
    return { where: where.join(" AND "), params };
  }

  function previewRule(match: RuleMatch): RulePreview {
    const { where, params } = matchSql(match);
    const count = (more = "") =>
      int(sql.all(`SELECT COUNT(*) AS n FROM ${ENTRIES} WHERE ${where}${more}`, ...params)[0]?.n);
    return {
      matches: count(),
      uncategorized: count(` AND ${UNCATEGORIZED}`),
      sample: toEntries(
        sql.all(
          `SELECT ${ENTRY_COLUMNS} FROM ${ENTRIES} WHERE ${where}
           ORDER BY l.booked_on DESC, l.seq DESC LIMIT 12`,
          ...params,
        ),
      ),
    };
  }

  /**
   * Has a rule decide the entries it matches that nobody has decided: a category where there is
   * none, its merchant where none is set. `scope` narrows it to an import's lines or one entry.
   */
  function runRule(record: Recorder, rule: Rule, scope = "", ...scoped: SqlValue[]): number {
    const { where, params } = matchSql(rule.match);
    const ids = sql
      .all(
        `SELECT l.id FROM ${ENTRIES} WHERE ${where} AND ${UNCATEGORIZED}${scope}`,
        ...params,
        ...scoped,
      )
      .map((row) => String(row.id));
    for (const id of ids) {
      const current = layerState(id)!;
      const patch: Partial<LayerState> = {
        ruleId: rule.id,
        ...(rule.set.categoryId ? { categoryId: rule.set.categoryId } : {}),
        ...(rule.set.merchant && !current.merchant ? { merchant: rule.set.merchant } : {}),
      };
      const before = read("layer", id, Object.keys(patch));
      applyLayer(id, patch);
      record("layer", id, before, patch);
    }
    return ids.length;
  }

  /** Every rule, oldest first, over new lines: the first to match an entry decides it. */
  function runRules(record: Recorder, scope: string, ...scoped: SqlValue[]): void {
    for (const rule of rules()) runRule(record, rule, scope, ...scoped);
  }

  function createRule(actor: Actor, input: NewRule): Changed<{ rule: Rule; applied: number }> {
    if (input.set.categoryId) category(input.set.categoryId);
    if (input.match.account) account(input.match.account);
    const asked = { ...input.match, text: input.match.text.toLowerCase() };
    if (rules().some((r) => same({ ...r.match, text: r.match.text.toLowerCase() }, asked)))
      throw conflict("There is already a rule for that.");
    return change(
      actor,
      ({ applied }) =>
        `Added a rule for “${input.match.text}”${applied ? ` and applied it to ${applied === 1 ? "an entry" : `${applied} entries`}` : ""}`,
      (record) => {
        const rule: Rule = { id: newId(), match: input.match, set: input.set };
        applyRule(rule.id, { match: rule.match, set: rule.set });
        record("rule", rule.id, null, { match: rule.match, set: rule.set });
        return { rule, applied: input.applyToPast ? runRule(record, rule) : 0 };
      },
    );
  }

  /** The rule stops deciding new entries; what it decided stays. */
  function removeRule(actor: Actor, id: string): Changed<null> {
    const before = ruleState(id);
    if (!before) throw notFound("The rule");
    return change(
      actor,
      () => `Removed the rule for “${before.match.text}”`,
      (record) => {
        applyRule(id, null);
        record("rule", id, before, null);
        return null;
      },
    );
  }

  function setPair(
    record: Recorder,
    a: string,
    aWith: string | null,
    b: string,
    bWith: string | null,
  ): void {
    for (const [id, pairedWith] of [
      [a, aWith],
      [b, bWith],
    ] as const) {
      const before = read("layer", id, ["pairedWith"]);
      applyLayer(id, { pairedWith });
      record("layer", id, before, { pairedWith });
    }
  }

  /**
   * Money out of one account and the same into another within three days, neither paired yet:
   * what looks like one transfer. Only where each side has one such match.
   */
  function transferSuggestions(): { out: string; in: string }[] {
    const rows = sql.all(
      `SELECT a.id AS out_id, b.id AS in_id FROM ledger_lines a
       JOIN ledger_layer ya ON ya.line_id = a.id
       JOIN ledger_lines b ON b.amount_minor = -a.amount_minor AND b.currency = a.currency
         AND b.account_id <> a.account_id AND b.voided = 0
         AND b.booked_on BETWEEN date(a.booked_on, '-3 days') AND date(a.booked_on, '+3 days')
       JOIN ledger_layer yb ON yb.line_id = b.id
       WHERE a.voided = 0 AND a.amount_minor < 0 AND NOT ${paired("ya")} AND NOT ${paired("yb")}
       ORDER BY a.booked_on DESC, a.seq DESC LIMIT 2000`,
    );
    const times = new Map<string, number>();
    for (const row of rows)
      for (const id of [row.out_id, row.in_id])
        times.set(String(id), (times.get(String(id)) ?? 0) + 1);
    return rows
      .filter((row) => times.get(String(row.out_id)) === 1 && times.get(String(row.in_id)) === 1)
      .map((row) => ({ out: String(row.out_id), in: String(row.in_id) }));
  }

  function suggestedTransfers(): TransferSuggestion[] {
    const pairs = transferSuggestions().slice(0, 200);
    const found = entriesById(pairs.flatMap((p) => [p.out, p.in]));
    return pairs.map((p) => ({ out: found.get(p.out)!, in: found.get(p.in)! }));
  }

  /** Pairs entries as transfers: each two in different accounts, one out and the same in. */
  function pairTransfers(
    actor: Actor,
    pairs: readonly (readonly [string, string])[],
  ): Changed<{ paired: number }> {
    const found = entriesById(pairs.flat());
    const taken = new Set<string>();
    for (const [a, b] of pairs) {
      const one = found.get(a);
      const other = found.get(b);
      if (!one || !other) throw notFound("The entry");
      if (one.pairedWith || other.pairedWith || taken.has(a) || taken.has(b) || a === b)
        throw invalid("An entry is one side of one transfer.");
      if (one.accountId === other.accountId) throw invalid("A transfer is between two accounts.");
      const same = one.currency === other.currency;
      if (
        same ? one.amountMinor + other.amountMinor !== 0 : one.amountMinor * other.amountMinor >= 0
      )
        throw invalid("A transfer leaves one account as it arrives in the other.");
      taken.add(a).add(b);
    }
    return change(
      actor,
      () => (pairs.length === 1 ? "Paired a transfer" : `Paired ${pairs.length} transfers`),
      (record) => {
        for (const [a, b] of pairs) setPair(record, a, b, b, a);
        return { paired: pairs.length };
      },
    );
  }

  function unpairTransfer(actor: Actor, id: string): Changed<null> {
    const other = toEntries([entryRow(id)])[0]!.pairedWith;
    if (!other) throw invalid("That entry isn't part of a transfer.");
    return change(
      actor,
      () => "Unpaired a transfer",
      (record) => {
        setPair(record, id, null, other, null);
        return null;
      },
    );
  }

  /**
   * The other side of an entry, in an account that has no statement to hold it: the cash an ATM
   * withdrawal put in the wallet. Added by hand there and paired, as one change.
   */
  function addCounterpart(actor: Actor, entryId: string, accountId: string): Changed<Entry> {
    const entry = toEntries([entryRow(entryId)])[0]!;
    if (entry.pairedWith) throw invalid("An entry is one side of one transfer.");
    const from = accountState(entry.accountId)!;
    const to = usable(accountId);
    if (accountId === entry.accountId) throw invalid("A transfer is between two accounts.");
    if (to.currency !== entry.currency)
      throw invalid(`${to.name} is in ${to.currency}: add its side by hand, then pair them.`);
    return change(
      actor,
      () => `Recorded a transfer ${entry.amountMinor < 0 ? "to" : "from"} ${to.name}`,
      (record) => {
        const id = newId();
        insertLine(
          {
            id,
            accountId,
            currency: to.currency,
            bookedOn: entry.bookedOn,
            valueOn: null,
            amountMinor: -entry.amountMinor,
            description: `${entry.amountMinor < 0 ? "From" : "To"} ${from.name}`,
            counterparty: null,
            counterpartyAccount: null,
            reference: null,
            externalId: null,
            raw: null,
            source: "manual",
            importId: null,
            key: null,
          },
          { categoryId: null, note: "" },
        );
        record("line", id, null, lineState(id));
        setPair(record, entryId, id, id, entryId);
        return toEntries([entryRow(id)])[0]!;
      },
    );
  }

  function annotate(actor: Actor, { ids, set }: Annotation): Changed<{ changed: number }> {
    const patch: Partial<LayerState> = { ...set };
    if (patch.categoryId) category(patch.categoryId);
    for (const split of patch.splits ?? []) if (split.categoryId) category(split.categoryId);
    if (patch.tags) patch.tags = [...new Set(patch.tags)];
    if (patch.tabId && !tabState(patch.tabId)) throw notFound("That tab");
    for (const proof of patch.proofIds ?? []) if (!proofState(proof)) throw notFound("The proof");
    // With proof, it is neither owed one nor in no need of one.
    if (patch.proofIds?.length) patch.proofMark = null;
    // Decided by hand, it is no longer the rule's.
    if (patch.categoryId !== undefined || patch.splits) patch.ruleId = null;
    if (patch.splits?.length) {
      if (ids.length !== 1) throw invalid("Split one entry at a time.");
      const row = entryRow(ids[0]!);
      if (patch.splits.reduce((sum, s) => sum + s.amountMinor, 0) !== int(row.amount_minor))
        throw invalid("The parts don't add up to the entry's amount.");
      patch.categoryId = null;
    } else if (patch.categoryId !== undefined) patch.splits = [];
    const keys = Object.keys(patch);
    const only = keys.every((k) => k === "categoryId" || k === "splits" || k === "ruleId");
    const owed = keys.length === 1 && patch.tabId ? tabState(patch.tabId)!.name : null;
    return change(
      actor,
      ({ changed }) =>
        `${owed ? "Put" : patch.splits?.length ? "Split" : only ? "Categorized" : "Edited"} ${changed === 1 ? "an entry" : `${changed} entries`}${owed ? ` on ${owed}` : ""}`,
      (record) => {
        let changed = 0;
        for (const id of ids) {
          entryRow(id);
          const before = read("layer", id, keys);
          if (same(before, patch)) continue;
          applyLayer(id, patch);
          record("layer", id, before, patch);
          changed++;
        }
        return { changed };
      },
    );
  }

  function previewImport(accountId: string, lines: readonly Line[]): ImportPreview {
    usable(accountId);
    const days = lines.map((l) => l.bookedOn).sort();
    const held = sql.all(
      "SELECT fingerprint, external_id FROM ledger_lines WHERE account_id = ? AND voided = 0 AND booked_on >= ? AND booked_on <= ?",
      accountId,
      days[0]!,
      days.at(-1)!,
    );
    const ids = new Set(
      lines.some((l) => l.externalId)
        ? sql
            .all(
              "SELECT external_id FROM ledger_lines WHERE account_id = ? AND voided = 0 AND external_id IS NOT NULL",
              accountId,
            )
            .map((row) => String(row.external_id))
        : [],
    );
    // A statement may hold the same line twice (two coffees, one morning): the ledger holding one
    // makes only the first a duplicate.
    const all = new Map<string, number>();
    const unnamed = new Map<string, number>();
    for (const row of held) {
      const print = String(row.fingerprint);
      all.set(print, (all.get(print) ?? 0) + 1);
      if (row.external_id === null) unnamed.set(print, (unnamed.get(print) ?? 0) + 1);
    }
    const met = new Map<string, number>();
    const statuses = lines.map((line) => {
      if (line.externalId) {
        if (ids.has(line.externalId)) return "duplicate";
        ids.add(line.externalId);
      }
      const print = fingerprint(line);
      const nth = met.get(print) ?? 0;
      met.set(print, nth + 1);
      // One the bank names can only be a line the ledger holds unnamed, from another format.
      return nth < ((line.externalId ? unnamed : all).get(print) ?? 0) ? "duplicate" : "new";
    });
    const fresh = statuses.filter((s) => s === "new").length;
    return { lines: statuses, new: fresh, duplicates: statuses.length - fresh };
  }

  function toImport(row: SqlRow): Import {
    return {
      id: String(row.id),
      accountId: String(row.account_id),
      name: String(row.name),
      format: row.format as Import["format"],
      added: int(row.added),
      duplicates: int(row.duplicates),
      createdAt: new Date(int(row.at)).toISOString(),
      actor: { id: String(row.actor_id), name: String(row.actor_name) },
      undone: row.voided === 1,
    };
  }

  const IMPORTS =
    "SELECT i.*, b.at, b.actor_id, b.actor_name FROM ledger_imports i JOIN ledger_batches b ON b.id = i.batch";

  function imports(): Import[] {
    return sql.all(`${IMPORTS} ORDER BY b.seq DESC LIMIT 200`).map(toImport);
  }

  /** Adds the statement's lines the ledger doesn't hold yet. */
  function importLines(actor: Actor, input: ImportInput): Changed<Import> {
    const sent = sql.all(`${IMPORTS} WHERE i.key = ?`, input.key)[0];
    if (sent) return { data: toImport(sent), batch: String(sent.batch) };
    const { currency } = usable(input.accountId);
    const preview = previewImport(input.accountId, input.lines);
    const id = newId();
    const nothing: Import = {
      id,
      accountId: input.accountId,
      name: input.name,
      format: input.format,
      added: 0,
      duplicates: preview.duplicates,
      createdAt: new Date(now()).toISOString(),
      actor,
      undone: false,
    };
    if (!preview.new) return { data: nothing, batch: null };
    const done = change(
      actor,
      () =>
        `Imported ${preview.new === 1 ? "an entry" : `${preview.new} entries`} from ${input.name}`,
      (record, batch) => {
        input.lines.forEach((line, i) => {
          if (preview.lines[i] !== "new") return;
          insertLine(
            {
              ...line,
              id: newId(),
              accountId: input.accountId,
              currency,
              source: "import",
              importId: id,
              key: null,
            },
            { categoryId: null, note: "" },
          );
        });
        sql.run(
          "INSERT INTO ledger_imports (id, account_id, name, format, key, added, duplicates, batch) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          id,
          input.accountId,
          input.name,
          input.format,
          input.key,
          preview.new,
          preview.duplicates,
          batch,
        );
        record("import", id, null, importState(id));
        runRules(record, " AND l.import_id = ?", id);
      },
    );
    return { data: toImport(sql.all(`${IMPORTS} WHERE i.id = ?`, id)[0]!), batch: done.batch };
  }

  /**
   * Takes a batch back, by writing its reverse. What has changed again since is left as it is
   * now: undoing a bulk edit doesn't overwrite a later correction.
   */
  function undo(actor: Actor, batch: string): Changed<{ reverted: number; skipped: number }> {
    const target = sql.all("SELECT summary FROM ledger_batches WHERE id = ?", batch)[0];
    if (!target) throw notFound("That change");
    if (sql.all("SELECT 1 FROM ledger_batches WHERE undoes = ? LIMIT 1", batch)[0])
      throw conflict("That was already undone.");
    const steps = sql.all("SELECT * FROM ledger_changes WHERE batch = ? ORDER BY seq DESC", batch);
    const summary = String(target.summary);
    return change(
      actor,
      () =>
        summary.startsWith("Undid: ")
          ? `Redid: ${summary.slice(7)}`
          : `Undid: ${summary.replace(/^Redid: /, "")}`,
      (record) => {
        let reverted = 0;
        for (const step of steps) {
          const kind = step.kind as Kind;
          const id = String(step.target);
          const before: unknown = step.before === null ? null : JSON.parse(String(step.before));
          const after: unknown = step.after === null ? null : JSON.parse(String(step.after));
          const keys = kind === "layer" ? Object.keys(after as object) : undefined;
          if (!same(read(kind, id, keys), after)) continue;
          apply(kind, id, before);
          record(kind, id, after, before);
          reverted++;
        }
        if (!reverted) throw conflict("Nothing left to undo: it has all changed since.");
        return { reverted, skipped: steps.length - reverted };
      },
      batch,
    );
  }

  function recurringState(id: string): { off: true; name: string } | null {
    const row = sql.all("SELECT name FROM ledger_recurring_off WHERE id = ?", id)[0];
    return row ? { off: true, name: String(row.name) } : null;
  }

  function applyRecurring(id: string, state: { off: true; name: string } | null): void {
    if (state)
      sql.run(
        "INSERT OR REPLACE INTO ledger_recurring_off (id, name) VALUES (?, ?)",
        id,
        state.name,
      );
    else sql.run("DELETE FROM ledger_recurring_off WHERE id = ?", id);
  }

  /** What recurs in the last two years of the ledger, and where it takes each account from today. */
  function forecast(days: number): Forecast {
    const today = new Date(now()).toISOString().slice(0, 10);
    const lines = sql
      .all(
        `SELECT l.id, l.account_id, l.booked_on, l.amount_minor, l.currency, l.description, l.counterparty,
           y.merchant, y.category_id,
           (SELECT p.account_id FROM ledger_lines p WHERE p.id = y.paired_with AND p.voided = 0) AS transfer_to
         FROM ${ENTRIES} WHERE l.voided = 0 AND l.booked_on BETWEEN date(?, '-800 days') AND ?
         ORDER BY l.booked_on, l.seq`,
        today,
        today,
      )
      .map((row) => ({
        id: String(row.id),
        accountId: String(row.account_id),
        bookedOn: String(row.booked_on),
        amountMinor: int(row.amount_minor),
        currency: String(row.currency),
        description: String(row.description),
        counterparty: text(row.counterparty),
        merchant: text(row.merchant),
        categoryId: text(row.category_id),
        transferTo: text(row.transfer_to),
      }));
    const off = new Set(
      sql.all("SELECT id FROM ledger_recurring_off").map((row) => String(row.id)),
    );
    return project(lines, accounts(), off, today, days);
  }

  /** Says a series the ledger found isn't one to expect (`off`), or that it is after all. */
  function setRecurring(actor: Actor, id: string, off: boolean): Changed<null> {
    const found = forecast(60).recurring.find((r) => r.id === id);
    const before = recurringState(id);
    if (!found && !before) throw notFound("That recurring payment");
    const name = found?.name ?? before!.name;
    return change(
      actor,
      () => (off ? `Stopped expecting ${name}` : `Expecting ${name} again`),
      (record) => {
        const after = off ? ({ off: true, name } as const) : null;
        if (same(before, after)) return null;
        applyRecurring(id, after);
        record("recurring", id, before, after);
        return null;
      },
    );
  }

  function overview(): Overview {
    const list = accounts();
    const balances = new Map<string, number>();
    for (const a of list)
      if (!a.archived) balances.set(a.currency, (balances.get(a.currency) ?? 0) + a.balanceMinor);
    return {
      accounts: list,
      balances: [...balances].map(([currency, balanceMinor]) => ({ currency, balanceMinor })),
      uncategorized: int(
        sql.all(`SELECT COUNT(*) AS n FROM ${ENTRIES} WHERE l.voided = 0 AND ${UNCATEGORIZED}`)[0]
          ?.n,
      ),
      transfersToPair: transferSuggestions().length,
      proofsToMatch: proofs(true).length,
    };
  }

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
        raw:
          rows[i]!.raw === null
            ? null
            : (JSON.parse(String(rows[i]!.raw)) as Record<string, string>),
        importName: text(rows[i]!.import_name),
      })),
      changes: [...allChanges()],
    };
  }

  return {
    seed,
    overview,
    accounts,
    createAccount,
    updateAccount,
    categories,
    createCategory,
    updateCategory,
    tabs,
    createTab,
    updateTab,
    entries,
    entry,
    createEntry,
    amendEntry,
    removeEntry,
    annotate,
    previewImport,
    importLines,
    imports,
    history,
    changes,
    undo,
    proofs,
    proof,
    addProof,
    describeProof,
    proofMatches,
    matchProofs,
    removeProof,
    feeds,
    feedAccess,
    saveFeed,
    feedSynced,
    removeFeed,
    accountByNumber,
    rules,
    previewRule,
    createRule,
    removeRule,
    suggestedTransfers,
    forecast,
    setRecurring,
    pairTransfers,
    unpairTransfer,
    addCounterpart,
    exportCsv,
    exportAll,
  };
}
