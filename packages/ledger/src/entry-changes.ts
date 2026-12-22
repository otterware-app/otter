import type { Mutable } from "effect/Types";
import type { Actor, Entry } from "@otter/contracts/accounting";

import type { AccountsAndCategories } from "./accounts-and-categories.ts";
import type { EntryQueries } from "./entry-queries.ts";
import type { Rules } from "./rules.ts";
import {
  type Annotation,
  type Changed,
  type EntryPatch,
  type LayerState,
  type LineState,
  type NewEntry,
  type Recorder,
  type Store,
  type TabState,
  int,
  invalid,
  notFound,
  same,
} from "./store.ts";

function withConsequences(set: Annotation["set"]): Partial<LayerState> {
  const patch: Mutable<Partial<LayerState>> = { ...set };
  if (patch.tags) patch.tags = [...new Set(patch.tags)];
  if (patch.proofIds?.length) patch.proofMark = null;
  const categorizedByHand = patch.categoryId !== undefined || patch.splits;
  if (categorizedByHand) patch.ruleId = null;
  if (patch.splits?.length) patch.categoryId = null;
  else if (patch.categoryId !== undefined) patch.splits = [];
  return patch;
}

const CATEGORIZING = new Set(["categoryId", "splits", "ruleId"]);

function decisionSummary(patch: Partial<LayerState>, tab: TabState | null, changed: number) {
  const entries = changed === 1 ? "an entry" : `${changed} entries`;
  const keys = Object.keys(patch);
  if (keys.length === 1 && tab?.name) return `Put ${entries} on ${tab.name}`;
  if (patch.splits?.length) return `Split ${entries}`;
  return `${keys.every((key) => CATEGORIZING.has(key)) ? "Categorized" : "Edited"} ${entries}`;
}

export function entryChanges(
  store: Store,
  { usable, category }: AccountsAndCategories,
  { entryRow, singleEntry }: EntryQueries,
  { runRules }: Rules,
) {
  const {
    sql,
    change,
    newId,
    insertLine,
    lineRow,
    lineState,
    applyLine,
    layerState,
    applyLayer,
    read,
  } = store;

  function createEntry(actor: Actor, input: NewEntry): Changed<Entry> {
    const sent = sql.all("SELECT id FROM ledger_lines WHERE key = ?", input.key)[0];
    if (sent) return { data: singleEntry(String(sent.id)), batch: null };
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
        runRules(record, { lineId: id });
        return singleEntry(id);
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
        if (same(before, after)) return singleEntry(id);
        const other = singleEntry(id).pairedWith;
        // No longer the other side of its transfer: each is an entry of its own again.
        if (
          other &&
          (after.amountMinor !== before.amountMinor || after.accountId !== before.accountId)
        )
          setPair(record, id, null, other, null);
        applyLine(id, after);
        record("line", id, before, after);
        const splits = layerState(id)!.splits;
        // Parts that no longer add up to the amount aren't its parts.
        if (after.amountMinor !== before.amountMinor && splits.length) {
          applyLayer(id, { splits: [] });
          record("layer", id, { splits }, { splits: [] });
        }
        return singleEntry(id);
      },
    );
  }

  function removeEntry(actor: Actor, id: string): Changed<null> {
    const before = manual(id);
    return change(
      actor,
      () => "Deleted an entry",
      (record) => {
        const other = singleEntry(id).pairedWith;
        // Its transfer's other side is an entry of its own again.
        if (other) setPair(record, id, null, other, null);
        applyLine(id, null);
        record("line", id, before, null);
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

  function checkDecided({ categoryId, splits, tabId, proofIds }: Annotation["set"]) {
    const chosen = [categoryId, ...(splits ?? []).map((split) => split.categoryId)];
    for (const id of chosen) if (id) category(id);
    const tab = tabId ? (read("tab", tabId) as TabState | null) : null;
    if (tabId && !tab) throw notFound("That tab");
    for (const proof of proofIds ?? []) if (!read("proof", proof)) throw notFound("The proof");
    return tab;
  }

  function checkParts(ids: readonly string[], parts: LayerState["splits"]) {
    if (ids.length !== 1) throw invalid("Split one entry at a time.");
    const row = entryRow(ids[0]!);
    if (parts.reduce((sum, part) => sum + part.amountMinor, 0) !== int(row.amount_minor))
      throw invalid("The parts don't add up to the entry's amount.");
  }

  function annotate(actor: Actor, { ids, set }: Annotation): Changed<{ changed: number }> {
    const tab = checkDecided(set);
    if (set.splits?.length) checkParts(ids, set.splits);
    const patch = withConsequences(set);
    const keys = Object.keys(patch);
    return change(
      actor,
      ({ changed }) => decisionSummary(patch, tab, changed),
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

  return { createEntry, amendEntry, removeEntry, setPair, annotate };
}
