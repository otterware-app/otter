import type { Actor } from "@otter/contracts/accounting";

import type { EntryQueries } from "./entry-queries.ts";
import { changeStep, type ChangeStep } from "./history.ts";
import {
  type Changed,
  type LayerState,
  type LineState,
  type Store,
  conflict,
  int,
  notFound,
  same,
} from "./store.ts";

// An amount edit clears the old splits. Restore the amount first, or its own splits
// look like a subsequent decision and block it. On redo, remove the splits first.
function undoOrder(steps: ChangeStep[]) {
  const lines = new Set(steps.filter((s) => s.kind === "line").map((s) => s.target));
  if (!lines.size) return steps;
  const first: ChangeStep[] = [];
  const parts: ChangeStep[] = [];
  for (const step of steps) {
    const layer = step.kind === "layer" ? (step.before as Partial<LayerState>) : null;
    if (layer?.splits?.length && lines.has(step.target)) parts.push(step);
    else first.push(step);
  }
  return first.concat(parts);
}

export function undoFunction(store: Store, { singleEntry, entriesById }: EntryQueries) {
  const { sql, change, read, apply, lineRow, layerState } = store;

  /**
   * Whether an entry's amount or account can't go back: its parts, or its transfer's other side,
   * were decided since on what it has now.
   */
  function holdsAmount(id: string, before: LineState | null, after: LineState | null): boolean {
    if (!before || !after) return false;
    if (before.amountMinor === after.amountMinor && before.accountId === after.accountId)
      return false;
    const entry = singleEntry(id);
    return entry.splits.length > 0 || entry.pairedWith !== null;
  }

  /** Whether two entries are each other's side of a transfer still, for an undo that would pair them again. */
  function stillPair(id: string, otherId: string): boolean {
    const found = entriesById([id, otherId]);
    const one = found.get(id);
    const other = found.get(otherId);
    if (!one || !other || one.accountId === other.accountId) return false;
    if (other.pairedWith && other.pairedWith !== id) return false;
    return one.currency === other.currency
      ? one.amountMinor + other.amountMinor === 0
      : one.amountMinor * other.amountMinor < 0;
  }

  function canRestoreLayer(id: string, patch: Partial<LayerState>) {
    if (patch.pairedWith && !stillPair(id, patch.pairedWith)) return false;
    if (patch.splits?.length) {
      const row = lineRow(id);
      if (
        !row ||
        patch.splits.reduce((sum, part) => sum + part.amountMinor, 0) !== int(row.amount_minor)
      )
        return false;
      // Amount edits only recorded the splits. Keep a category chosen after that edit.
      if (patch.categoryId === undefined && layerState(id)?.categoryId) return false;
    }
    return true;
  }

  /**
   * Takes a batch back, by writing its reverse. What has changed again since is left as it is
   * now: undoing a bulk edit doesn't overwrite a later correction.
   */
  return function undo(
    actor: Actor,
    batch: string,
  ): Changed<{ reverted: number; skipped: number }> {
    const target = sql.all("SELECT summary FROM ledger_batches WHERE id = ?", batch)[0];
    if (!target) throw notFound("That change");
    if (sql.all("SELECT 1 FROM ledger_batches WHERE undoes = ? LIMIT 1", batch)[0])
      throw conflict("That was already undone.");
    const steps = sql
      .all("SELECT * FROM ledger_changes WHERE batch = ? ORDER BY seq DESC", batch)
      .map(changeStep);
    const summary = String(target.summary);
    return change(
      actor,
      () =>
        summary.startsWith("Undid: ")
          ? `Redid: ${summary.slice(7)}`
          : `Undid: ${summary.replace(/^Redid: /, "")}`,
      (record) => {
        let reverted = 0;
        for (const { kind, target: id, before, after } of undoOrder(steps)) {
          const keys = kind === "layer" ? Object.keys(after as object) : undefined;
          if (!same(read(kind, id, keys), after)) continue;
          if (
            kind === "line" &&
            holdsAmount(id, before as LineState | null, after as LineState | null)
          )
            continue;
          if (kind === "layer" && !canRestoreLayer(id, before as Partial<LayerState>)) continue;
          apply(kind, id, before);
          record(kind, id, after, before);
          reverted++;
        }
        if (!reverted) throw conflict("Nothing left to undo: it has all changed since.");
        return { reverted, skipped: steps.length - reverted };
      },
      batch,
    );
  };
}
