import * as Snapshots from "./snapshots.ts";
import * as Effect from "effect/Effect";
import type { LedgerResult } from "./sql.ts";
import { SqlClient } from "effect/sql/SqlClient";
import * as Rows from "./rows.ts";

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
    change,
    newId,
    insertLines,
    lineRow,
    lineState,
    applyLine,
    layerState,
    applyLayer,
    read,
  } = store;

  const createEntry = Effect.fnUntraced(function* (
    actor: Actor,
    input: NewEntry,
  ): LedgerResult<Changed<Entry>> {
    const sql = yield* SqlClient;
    const sent = Rows.id(yield* sql`SELECT id FROM ledger_lines WHERE key = ${input.key}`)[0];
    if (sent) return { data: yield* singleEntry(sent.id), batch: null };
    const { currency } = yield* usable(input.accountId);
    if (input.categoryId) yield* category(input.categoryId);
    return yield* change(
      actor,
      () => "Added an entry",
      (record) =>
        Effect.gen(function* () {
          const id = newId();
          yield* insertLines(
            [
              {
                id,
                bookedOn: input.bookedOn,
                valueOn: null,
                amountMinor: input.amountMinor,
                description: input.description,
                counterparty: input.counterparty,
                counterpartyAccount: null,
                reference: null,
                externalId: null,
                raw: null,
              },
            ],
            {
              accountId: input.accountId,
              currency,
              source: "manual",
              importId: null,
              key: input.key,
            },
            { categoryId: input.categoryId, note: input.note },
          );
          yield* record("line", id, null, yield* lineState(id));
          yield* runRules(record, { lineId: id });
          return yield* singleEntry(id);
        }),
    );
  });

  const manual = Effect.fnUntraced(function* (id: string): LedgerResult<LineState> {
    const row = yield* lineRow(id);
    if (!row || row.voided !== 0) return yield* notFound("The entry");
    if (row.source !== "manual")
      return yield* invalid("A line from a statement stays as the bank stated it.");
    return (yield* lineState(id))!;
  });

  const amendEntry = Effect.fnUntraced(function* (
    actor: Actor,
    id: string,
    patch: EntryPatch,
  ): LedgerResult<Changed<Entry>> {
    const before = yield* manual(id);
    const after = { ...before, ...patch };
    if (after.accountId !== before.accountId) yield* usable(after.accountId);
    return yield* change(
      actor,
      () => "Edited an entry",
      (record) =>
        Effect.gen(function* () {
          if (same(before, after)) return yield* singleEntry(id);
          const other = (yield* singleEntry(id)).pairedWith;
          // No longer the other side of its transfer: each is an entry of its own again.
          if (
            other &&
            (after.amountMinor !== before.amountMinor || after.accountId !== before.accountId)
          )
            yield* setPair(record, id, null, other, null);
          yield* applyLine(id, after);
          yield* record("line", id, before, after);
          const splits = (yield* layerState(id))!.splits;
          // Parts that no longer add up to the amount aren't its parts.
          if (after.amountMinor !== before.amountMinor && splits.length) {
            yield* applyLayer(id, { splits: [] });
            yield* record("layer", id, { splits }, { splits: [] });
          }
          return yield* singleEntry(id);
        }),
    );
  });

  const removeEntry = Effect.fnUntraced(function* (
    actor: Actor,
    id: string,
  ): LedgerResult<Changed<null>> {
    const before = yield* manual(id);
    return yield* change(
      actor,
      () => "Deleted an entry",
      (record) =>
        Effect.gen(function* () {
          const other = (yield* singleEntry(id)).pairedWith;
          // Its transfer's other side is an entry of its own again.
          if (other) yield* setPair(record, id, null, other, null);
          yield* applyLine(id, null);
          yield* record("line", id, before, null);
          return null;
        }),
    );
  });

  const setPair = Effect.fnUntraced(function* (
    record: Recorder,
    a: string,
    aWith: string | null,
    b: string,
    bWith: string | null,
  ): LedgerResult<void> {
    for (const [id, pairedWith] of [
      [a, aWith],
      [b, bWith],
    ] as const) {
      const before = yield* read("layer", id, ["pairedWith"]);
      yield* applyLayer(id, { pairedWith });
      yield* record("layer", id, before, { pairedWith });
    }
  });

  const checkDecided = Effect.fnUntraced(function* ({
    categoryId,
    splits,
    tabId,
    proofIds,
  }: Annotation["set"]) {
    const chosen = [categoryId, ...(splits ?? []).map((split) => split.categoryId)];
    for (const id of chosen) if (id) yield* category(id);
    const tab = tabId ? Snapshots.tab(yield* read("tab", tabId)) : null;
    if (tabId && !tab) return yield* notFound("That tab");
    for (const proof of proofIds ?? [])
      if (!(yield* read("proof", proof))) return yield* notFound("The proof");
    return tab;
  });

  const checkParts = Effect.fnUntraced(function* (
    ids: readonly string[],
    parts: LayerState["splits"],
  ) {
    if (ids.length !== 1) return yield* invalid("Split one entry at a time.");
    const row = yield* entryRow(ids[0]!);
    if (parts.reduce((sum, part) => sum + part.amountMinor, 0) !== row.amount_minor)
      return yield* invalid("The parts don't add up to the entry's amount.");
  });

  const annotate = Effect.fnUntraced(function* (
    actor: Actor,
    { ids, set }: Annotation,
  ): LedgerResult<Changed<{ changed: number }>> {
    const tab = yield* checkDecided(set);
    if (set.splits?.length) yield* checkParts(ids, set.splits);
    const patch = withConsequences(set);
    const keys = Object.keys(patch);
    return yield* change<{ changed: number }>(
      actor,
      ({ changed }) => decisionSummary(patch, tab, changed),
      (record) =>
        Effect.gen(function* () {
          let changed = 0;
          for (const id of ids) {
            const line = yield* entryRow(id);
            const layer = (yield* layerState(id))!;
            const before = store.selectLayer(layer, keys);
            if (same(before, patch)) continue;
            yield* applyLayer(id, patch, { line, layer });
            yield* record("layer", id, before, patch);
            changed++;
          }
          return { changed };
        }),
    );
  });

  return { createEntry, amendEntry, removeEntry, setPair, annotate };
}
