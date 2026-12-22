import * as Snapshots from "./snapshots.ts";
import * as Effect from "effect/Effect";
import type { LedgerResult } from "./sql.ts";
import { SqlClient } from "effect/sql/SqlClient";
import * as Rows from "./rows.ts";

import type { Actor } from "@otter/contracts/accounting";

import type { EntryQueries } from "./entry-queries.ts";

import {
  type Changed,
  type LayerState,
  type LineState,
  type Store,
  conflict,
  notFound,
  same,
} from "./store.ts";

// An amount edit clears the old splits. Restore the amount first, or its own splits
// look like a subsequent decision and block it. On redo, remove the splits first.
function undoOrder(steps: readonly Rows.Step[]) {
  const lines = new Set(steps.filter((s) => s.kind === "line").map((s) => s.target));
  if (!lines.size) return steps;
  const first: Rows.Step[] = [];
  const parts: Rows.Step[] = [];
  for (const step of steps) {
    const layer = step.kind === "layer" ? Snapshots.layer(step.before) : null;
    if (layer?.splits?.length && lines.has(step.target)) parts.push(step);
    else first.push(step);
  }
  return first.concat(parts);
}

export function undoFunction(store: Store, { singleEntry, entriesById }: EntryQueries) {
  const { change, read, apply, lineRow, layerState } = store;

  /**
   * Whether an entry's amount or account can't go back: its parts, or its transfer's other side,
   * were decided since on what it has now.
   */
  const holdsAmount = Effect.fnUntraced(function* (
    id: string,
    before: LineState | null,
    after: LineState | null,
  ): LedgerResult<boolean> {
    if (!before || !after) return false;
    if (before.amountMinor === after.amountMinor && before.accountId === after.accountId)
      return false;
    const entry = yield* singleEntry(id);
    return entry.splits.length > 0 || entry.pairedWith !== null;
  });

  /** Whether two entries are each other's side of a transfer still, for an undo that would pair them again. */
  const stillPair = Effect.fnUntraced(function* (
    id: string,
    otherId: string,
  ): LedgerResult<boolean> {
    const found = yield* entriesById([id, otherId]);
    const one = found.get(id);
    const other = found.get(otherId);
    if (!one || !other || one.accountId === other.accountId) return false;
    if (other.pairedWith && other.pairedWith !== id) return false;
    return one.currency === other.currency
      ? one.amountMinor + other.amountMinor === 0
      : one.amountMinor * other.amountMinor < 0;
  });

  const canRestoreLayer = Effect.fnUntraced(function* (id: string, patch: Partial<LayerState>) {
    if (patch.pairedWith && !(yield* stillPair(id, patch.pairedWith))) return false;
    if (patch.splits?.length) {
      const row = yield* lineRow(id);
      if (
        !row ||
        patch.splits.reduce((sum, part) => sum + part.amountMinor, 0) !== row.amount_minor
      )
        return false;
      // Amount edits only recorded the splits. Keep a category chosen after that edit.
      if (patch.categoryId === undefined && (yield* layerState(id))?.categoryId) return false;
    }
    return true;
  });

  /**
   * Takes a batch back, by writing its reverse. What has changed again since is left as it is
   * now: undoing a bulk edit doesn't overwrite a later correction.
   */
  return Effect.fnUntraced(function* (
    actor: Actor,
    batch: string,
  ): LedgerResult<Changed<{ reverted: number; skipped: number }>> {
    const sql = yield* SqlClient;
    const target = Rows.summary(
      yield* sql`SELECT summary FROM ledger_batches WHERE id = ${batch}`,
    )[0];
    if (!target) return yield* notFound("That change");
    if (Rows.exists(yield* sql`SELECT 1 FROM ledger_batches WHERE undoes = ${batch} LIMIT 1`)[0])
      return yield* conflict("That was already undone.");
    const steps = Rows.step(
      yield* sql`SELECT * FROM ledger_changes WHERE batch = ${batch} ORDER BY seq DESC`,
    );
    const summary = target.summary;
    return yield* change(
      actor,
      () =>
        summary.startsWith("Undid: ")
          ? `Redid: ${summary.slice(7)}`
          : `Undid: ${summary.replace(/^Redid: /, "")}`,
      (record) =>
        Effect.gen(function* () {
          let reverted = 0;
          for (const { kind, target: id, before, after } of undoOrder(steps)) {
            const keys = kind === "layer" ? Object.keys(after ?? {}) : undefined;
            if (!same(yield* read(kind, id, keys), after)) continue;
            if (
              kind === "line" &&
              (yield* holdsAmount(id, Snapshots.line(before), Snapshots.line(after)))
            )
              continue;
            if (kind === "layer" && !(yield* canRestoreLayer(id, Snapshots.layer(before))))
              continue;
            yield* apply(kind, id, before);
            yield* record(kind, id, after, before);
            reverted++;
          }
          if (!reverted) return yield* conflict("Nothing left to undo: it has all changed since.");
          return { reverted, skipped: steps.length - reverted };
        }),
      batch,
    );
  });
}
