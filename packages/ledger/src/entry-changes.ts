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

  function annotate(actor: Actor, { ids, set }: Annotation): Changed<{ changed: number }> {
    const patch: Partial<LayerState> = { ...set };
    if (patch.categoryId) category(patch.categoryId);
    for (const split of patch.splits ?? []) if (split.categoryId) category(split.categoryId);
    if (patch.tags) patch.tags = [...new Set(patch.tags)];
    const tab = patch.tabId ? (read("tab", patch.tabId) as TabState | null) : null;
    if (patch.tabId && !tab) throw notFound("That tab");
    for (const proof of patch.proofIds ?? [])
      if (!read("proof", proof)) throw notFound("The proof");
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
    const owed = keys.length === 1 && tab ? tab.name : null;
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

  return { createEntry, amendEntry, removeEntry, setPair, annotate };
}
