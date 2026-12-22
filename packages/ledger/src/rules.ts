import * as Option from "effect/Option";
import * as S from "effect/Schema";
import {
  ruleSchema,
  type Actor,
  type Rule,
  type RuleMatch,
  type RulePreview,
} from "@otter/contracts/accounting";

import type { AccountsAndCategories } from "./accounts-and-categories.ts";
import type { EntryQueries } from "./entry-queries.ts";
import type { SqlRow, SqlValue } from "./sql.ts";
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
  int,
  notFound,
  same,
} from "./store.ts";

type NewLines = { lineId: string } | { importId: string };

const readMatch = S.decodeUnknownOption(S.fromJsonString(S.declare(S.is(ruleSchema.fields.match))));
const readEffect = S.decodeUnknownOption(S.fromJsonString(S.declare(S.is(ruleSchema.fields.set))));
function toRuleState(row: SqlRow): RuleState | null {
  const match = readMatch(String(row.match));
  const set = readEffect(String(row.effect));
  return Option.isSome(match) && Option.isSome(set) ? { match: match.value, set: set.value } : null;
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
  const { sql, change, newId, layerState, applyLayer, read, kinds } = store;

  function ruleState(id: string): RuleState | null {
    const row = sql.all(
      "SELECT match, effect FROM ledger_rules WHERE id = ? AND removed = 0",
      id,
    )[0];
    return row ? toRuleState(row) : null;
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
    return sql
      .all("SELECT * FROM ledger_rules WHERE removed = 0 ORDER BY position")
      .flatMap((row) => {
        const state = toRuleState(row);
        return state ? [{ id: String(row.id), ...state }] : [];
      });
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
  function runRule(record: Recorder, rule: Rule, scope?: NewLines): number {
    const { where, params } = matchSql(rule.match);
    let restriction = "";
    if (scope) {
      restriction = "lineId" in scope ? " AND l.id = ?" : " AND l.import_id = ?";
      params.push("lineId" in scope ? scope.lineId : scope.importId);
    }
    const ids = sql
      .all(
        `SELECT l.id FROM ${ENTRIES} WHERE ${where} AND ${UNCATEGORIZED}${restriction}`,
        ...params,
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
  function runRules(record: Recorder, scope: NewLines): void {
    for (const rule of rules()) runRule(record, rule, scope);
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

  kinds.rule = { state: ruleState, apply: (id, state) => applyRule(id, state as RuleState | null) };

  return { rules, previewRule, createRule, removeRule, runRules };
}

export type Rules = ReturnType<typeof ruleFunctions>;
