import * as Snapshots from "./snapshots.ts";
import * as Effect from "effect/Effect";
import type { LedgerResult, SqlValue } from "./sql.ts";
import { SqlClient } from "effect/sql/SqlClient";
import * as Rows from "./rows.ts";

import {
  type Actor,
  type Rule,
  type RuleMatch,
  type RulePreview,
} from "@otter/contracts/accounting";

import type { AccountsAndCategories } from "./accounts-and-categories.ts";
import type { EntryQueries } from "./entry-queries.ts";
import {
  ENTRIES,
  ENTRY_COLUMNS,
  UNCATEGORIZED,
  type Changed,
  type LayerState,
  type NewRule,
  type Recorder,
  type RuleState,
  type Store,
  conflict,
  notFound,
  same,
} from "./store.ts";

type NewLines = { lineId: string } | { importId: string };

function toRuleState(row: Rows.Decision): RuleState {
  return { match: row.match, set: row.effect };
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

export function ruleFunctions(
  store: Store,
  { account, category }: AccountsAndCategories,
  { toEntries }: EntryQueries,
) {
  const { change, newId, layerState, applyLayer, read, kinds } = store;

  const ruleState = Effect.fnUntraced(function* (id: string): LedgerResult<RuleState | null> {
    const sql = yield* SqlClient;
    const row = Rows.decision(
      yield* sql`SELECT match, effect FROM ledger_rules WHERE id = ${id} AND removed = 0`,
    )[0];
    return row ? toRuleState(row) : null;
  });

  const applyRule = Effect.fnUntraced(function* (
    id: string,
    state: RuleState | null,
  ): LedgerResult<void> {
    const sql = yield* SqlClient;
    if (!state) {
      yield* sql`UPDATE ledger_rules SET removed = 1 WHERE id = ${id}`;
      return;
    }
    yield* sql`INSERT INTO ledger_rules (id, match, effect, position)
       VALUES (${id}, ${JSON.stringify(state.match)}, ${JSON.stringify(state.set)}, (SELECT COALESCE(MAX(position), 0) + 1 FROM ledger_rules))
       ON CONFLICT (id) DO UPDATE SET match = excluded.match, effect = excluded.effect, removed = 0`;
  });

  const rules = Effect.fnUntraced(function* (): LedgerResult<Rule[]> {
    const sql = yield* SqlClient;
    return Rows.rule(
      yield* sql`SELECT * FROM ledger_rules WHERE removed = 0 ORDER BY position`,
    ).map((row) => ({ id: row.id, ...toRuleState(row) }));
  });

  const previewRule = Effect.fnUntraced(function* (match: RuleMatch): LedgerResult<RulePreview> {
    const sql = yield* SqlClient;
    const { where, params } = matchSql(match);
    const count = (more = "") =>
      Effect.gen(function* () {
        const sql = yield* SqlClient;
        return (
          Rows.count(
            yield* sql.unsafe(`SELECT COUNT(*) AS n FROM ${ENTRIES} WHERE ${where}${more}`, params),
          )[0]?.n ?? 0
        );
      });
    return {
      matches: yield* count(),
      uncategorized: yield* count(` AND ${UNCATEGORIZED}`),
      sample: yield* toEntries(
        Rows.entry(
          yield* sql.unsafe(
            `SELECT ${ENTRY_COLUMNS} FROM ${ENTRIES} WHERE ${where}
           ORDER BY l.booked_on DESC, l.seq DESC LIMIT 12`,
            params,
          ),
        ),
      ),
    };
  });

  /**
   * Has a rule decide the entries it matches that nobody has decided: a category where there is
   * none, its merchant where none is set. `scope` narrows it to an import's lines or one entry.
   */
  const runRule = Effect.fnUntraced(function* (
    record: Recorder,
    rule: Rule,
    scope?: NewLines,
  ): LedgerResult<number> {
    const sql = yield* SqlClient;
    const { where, params } = matchSql(rule.match);
    let restriction = "";
    if (scope) {
      restriction = "lineId" in scope ? " AND l.id = ?" : " AND l.import_id = ?";
      params.push("lineId" in scope ? scope.lineId : scope.importId);
    }
    const ids = Rows.id(
      yield* sql.unsafe(
        `SELECT l.id FROM ${ENTRIES} WHERE ${where} AND ${UNCATEGORIZED}${restriction}`,
        params,
      ),
    ).map((row) => row.id);
    for (const id of ids) {
      const current = (yield* layerState(id))!;
      const patch: Partial<LayerState> = {
        ruleId: rule.id,
        ...(rule.set.categoryId ? { categoryId: rule.set.categoryId } : {}),
        ...(rule.set.merchant && !current.merchant ? { merchant: rule.set.merchant } : {}),
      };
      const before = yield* read("layer", id, Object.keys(patch));
      yield* applyLayer(id, patch);
      yield* record("layer", id, before, patch);
    }
    return ids.length;
  });

  /** Every rule, oldest first, over new lines: the first to match an entry decides it. */
  const runRules = Effect.fnUntraced(function* (
    record: Recorder,
    scope: NewLines,
  ): LedgerResult<void> {
    for (const rule of yield* rules()) yield* runRule(record, rule, scope);
  });

  const createRule = Effect.fnUntraced(function* (
    actor: Actor,
    input: NewRule,
  ): LedgerResult<Changed<{ rule: Rule; applied: number }>> {
    if (input.set.categoryId) yield* category(input.set.categoryId);
    if (input.match.account) yield* account(input.match.account);
    const asked = { ...input.match, text: input.match.text.toLowerCase() };
    if ((yield* rules()).some((r) => same({ ...r.match, text: r.match.text.toLowerCase() }, asked)))
      return yield* conflict("There is already a rule for that.");
    return yield* change<{ rule: Rule; applied: number }>(
      actor,
      ({ applied }) =>
        `Added a rule for “${input.match.text}”${applied ? ` and applied it to ${applied === 1 ? "an entry" : `${applied} entries`}` : ""}`,
      (record) =>
        Effect.gen(function* () {
          const rule: Rule = { id: newId(), match: input.match, set: input.set };
          yield* applyRule(rule.id, { match: rule.match, set: rule.set });
          yield* record("rule", rule.id, null, { match: rule.match, set: rule.set });
          return { rule, applied: input.applyToPast ? yield* runRule(record, rule) : 0 };
        }),
    );
  });

  /** The rule stops deciding new entries; what it decided stays. */
  const removeRule = Effect.fnUntraced(function* (
    actor: Actor,
    id: string,
  ): LedgerResult<Changed<null>> {
    const before = yield* ruleState(id);
    if (!before) return yield* notFound("The rule");
    return yield* change(
      actor,
      () => `Removed the rule for “${before.match.text}”`,
      (record) =>
        Effect.gen(function* () {
          yield* applyRule(id, null);
          yield* record("rule", id, before, null);
          return null;
        }),
    );
  });

  kinds.rule = {
    state: ruleState,
    apply: (id, state) => applyRule(id, Snapshots.rule(state)),
  };

  return { rules, previewRule, createRule, removeRule, runRules };
}

export type Rules = ReturnType<typeof ruleFunctions>;
