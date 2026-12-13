import type { Actor, Import, ImportPreview } from "@otter/contracts/accounting";

import type { AccountsAndCategories } from "./accounts-and-categories.ts";
import type { Rules } from "./rules.ts";
import type { SqlRow } from "./sql.ts";
import {
  type Changed,
  type ImportInput,
  type Line,
  type Store,
  fingerprint,
  int,
} from "./store.ts";

const IMPORTS =
  "SELECT i.*, b.at, b.actor_id, b.actor_name FROM ledger_imports i JOIN ledger_batches b ON b.id = i.batch";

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

export function importFunctions(
  store: Store,
  { usable }: AccountsAndCategories,
  { runRules }: Rules,
) {
  const { sql, now, newId, change, insertLine, importState } = store;

  /** Which of a statement's lines the ledger holds already. `named`: those it held without the bank's id for them. */
  function compare(accountId: string, lines: readonly Line[]) {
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
  }

  function previewImport(accountId: string, lines: readonly Line[]): ImportPreview {
    usable(accountId);
    const { lines: statuses, new: fresh, duplicates } = compare(accountId, lines);
    return { lines: statuses, new: fresh, duplicates };
  }

  function imports(): Import[] {
    return sql.all(`${IMPORTS} ORDER BY b.seq DESC LIMIT 200`).map(toImport);
  }

  /** Adds the statement's lines the ledger doesn't hold yet. */
  function importLines(actor: Actor, input: ImportInput): Changed<Import> {
    const sent = sql.all(`${IMPORTS} WHERE i.key = ?`, input.key)[0];
    if (sent) return { data: toImport(sent), batch: String(sent.batch) };
    const { currency } = usable(input.accountId);
    const preview = compare(input.accountId, input.lines);
    // When the bank supplies an ID for an existing line, later statements can use that ID
    // even if the description changes. Learn all IDs in the same transaction as the import.
    function learnBankIds() {
      for (const { externalId, fingerprint: print } of preview.named)
        sql.run(
          `UPDATE ledger_lines SET external_id = ? WHERE seq = (
             SELECT seq FROM ledger_lines WHERE account_id = ? AND voided = 0 AND external_id IS NULL
               AND fingerprint = ? ORDER BY seq LIMIT 1)`,
          externalId,
          input.accountId,
          print,
        );
    }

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
      if (preview.named.length) sql.atomic(learnBankIds);
      return { data: nothing, batch: null };
    }
    const done = change(
      actor,
      () =>
        `Imported ${preview.new === 1 ? "an entry" : `${preview.new} entries`} from ${input.name}`,
      (record, batch) => {
        learnBankIds();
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
        runRules(record, { importId: id });
      },
    );
    return { data: toImport(sql.all(`${IMPORTS} WHERE i.id = ?`, id)[0]!), batch: done.batch };
  }

  return { previewImport, importLines, imports };
}
