import * as Effect from "effect/Effect";
import type { LedgerResult } from "./sql.ts";
import { SqlClient } from "effect/sql/SqlClient";
import * as Rows from "./rows.ts";

import type { Actor, Import, ImportPreview } from "@otter/contracts/accounting";

import type { AccountsAndCategories } from "./accounts-and-categories.ts";
import type { Rules } from "./rules.ts";

import { type Changed, type ImportInput, type Line, type Store, fingerprint } from "./store.ts";

const IMPORTS =
  "SELECT i.*, b.at, b.actor_id, b.actor_name FROM ledger_imports i JOIN ledger_batches b ON b.id = i.batch";

function toImport(row: Rows.Statement): Import {
  return {
    id: row.id,
    accountId: row.account_id,
    name: row.name,
    format: row.format,
    added: row.added,
    duplicates: row.duplicates,
    createdAt: new Date(row.at).toISOString(),
    actor: { id: row.actor_id, name: row.actor_name },
    undone: row.voided === 1,
  };
}

export function importFunctions(
  store: Store,
  { usable }: AccountsAndCategories,
  { runRules }: Rules,
) {
  const { now, newId, change, insertLine, importState } = store;

  /** Which of a statement's lines the ledger holds already. `named`: those it held without the bank's id for them. */
  const compare = Effect.fnUntraced(function* (accountId: string, lines: readonly Line[]) {
    const sql = yield* SqlClient;
    const days = lines.map((l) => l.bookedOn).sort();
    const held = Rows.fingerprint(
      yield* sql`SELECT fingerprint, external_id FROM ledger_lines WHERE account_id = ${accountId} AND voided = 0 AND booked_on >= ${days[0]!} AND booked_on <= ${days.at(-1)!}`,
    );
    const ids = new Set(
      lines.some((l) => l.externalId)
        ? Rows.external(
            yield* sql`SELECT external_id FROM ledger_lines WHERE account_id = ${accountId} AND voided = 0 AND external_id IS NOT NULL`,
          ).map((row) => row.external_id)
        : [],
    );
    // A statement may hold the same line twice (two coffees, one morning): the ledger holding one
    // makes only the first a duplicate.
    const all = new Map<string, number>();
    const unnamed = new Map<string, number>();
    for (const row of held) {
      const print = row.fingerprint;
      all.set(print, (all.get(print) ?? 0) + 1);
      if (row.external_id === null) unnamed.set(print, (unnamed.get(print) ?? 0) + 1);
    }
    const met = new Map<string, number>();
    const named: { externalId: string; fingerprint: string }[] = [];
    const statuses = lines.map((line) => {
      if (line.externalId) {
        if (ids.has(line.externalId)) return "duplicate";
        ids.add(line.externalId);
      }
      const print = fingerprint(line);
      const nth = met.get(print) ?? 0;
      met.set(print, nth + 1);
      // One the bank names can only be a line the ledger holds unnamed, from another format.
      if (nth >= ((line.externalId ? unnamed : all).get(print) ?? 0)) return "new";
      if (line.externalId) named.push({ externalId: line.externalId, fingerprint: print });
      return "duplicate";
    });
    const fresh = statuses.filter((s) => s === "new").length;
    return { lines: statuses, new: fresh, duplicates: statuses.length - fresh, named };
  });

  const previewImport = Effect.fnUntraced(function* (
    accountId: string,
    lines: readonly Line[],
  ): LedgerResult<ImportPreview> {
    yield* usable(accountId);
    const { lines: statuses, new: fresh, duplicates } = yield* compare(accountId, lines);
    return { lines: statuses, new: fresh, duplicates };
  });

  const imports = Effect.fnUntraced(function* (): LedgerResult<Import[]> {
    const sql = yield* SqlClient;
    return Rows.statement(yield* sql`${sql.literal(IMPORTS)} ORDER BY b.seq DESC LIMIT 200`).map(
      toImport,
    );
  });

  /** Adds the statement's lines the ledger doesn't hold yet. */
  const importLines = Effect.fnUntraced(function* (
    actor: Actor,
    input: ImportInput,
  ): LedgerResult<Changed<Import>> {
    const sql = yield* SqlClient;
    const sent = Rows.statement(yield* sql`${sql.literal(IMPORTS)} WHERE i.key = ${input.key}`)[0];
    if (sent) return { data: toImport(sent), batch: sent.batch };
    const { currency } = yield* usable(input.accountId);
    const preview = yield* compare(input.accountId, input.lines);
    // When the bank supplies an ID for an existing line, later statements can use that ID
    // even if the description changes. Learn all IDs in the same transaction as the import.
    const learnBankIds = Effect.fnUntraced(function* () {
      const sql = yield* SqlClient;
      for (const { externalId, fingerprint: print } of preview.named)
        yield* sql`UPDATE ledger_lines SET external_id = ${externalId} WHERE seq = (
             SELECT seq FROM ledger_lines WHERE account_id = ${input.accountId} AND voided = 0 AND external_id IS NULL
               AND fingerprint = ${print} ORDER BY seq LIMIT 1)`;
    });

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
    if (!preview.new) {
      if (preview.named.length) yield* learnBankIds();
      return { data: nothing, batch: null };
    }
    const done = yield* change(
      actor,
      () =>
        `Imported ${preview.new === 1 ? "an entry" : `${preview.new} entries`} from ${input.name}`,
      (record, batch) =>
        Effect.gen(function* () {
          yield* learnBankIds();
          for (const [i, line] of input.lines.entries()) {
            if (preview.lines[i] !== "new") continue;
            yield* insertLine(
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
          }
          yield* sql`INSERT INTO ledger_imports (id, account_id, name, format, key, added, duplicates, batch) VALUES (${id}, ${input.accountId}, ${input.name}, ${input.format}, ${input.key}, ${preview.new}, ${preview.duplicates}, ${batch})`;
          yield* record("import", id, null, yield* importState(id));
          yield* runRules(record, { importId: id });
        }),
    );
    return {
      data: toImport(Rows.statement(yield* sql`${sql.literal(IMPORTS)} WHERE i.id = ${id}`)[0]!),
      batch: done.batch,
    };
  });

  return { previewImport, importLines, imports };
}
