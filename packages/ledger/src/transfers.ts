import * as Effect from "effect/Effect";
import type { LedgerResult } from "./sql.ts";
import { SqlClient } from "effect/sql/SqlClient";
import * as Rows from "./rows.ts";

import type { Actor, Entry, TransferSuggestion } from "@otter/contracts/accounting";

import type { Core } from "./core.ts";
import { type Changed, invalid, notFound, paired } from "./store.ts";

/** Transfers: the two sides of money moved between the workspace's own accounts. */
export function transferFunctions(core: Core) {
  const {
    newId,
    change,
    accountState,
    lineState,
    insertLines,
    toEntries,
    entriesById,
    entryRow,
    usable,
    setPair,
  } = core;

  /**
   * Money out of one account and the same into another within three days, neither paired yet:
   * what looks like one transfer. Only where each side has one such match.
   */
  const transferSuggestions = Effect.fnUntraced(function* (): LedgerResult<
    { out: string; in: string }[]
  > {
    const sql = yield* SqlClient;
    const rows = Rows.pair(
      yield* sql`SELECT a.id AS out_id, b.id AS in_id FROM ledger_lines a
       JOIN ledger_layer ya ON ya.line_id = a.id
       JOIN ledger_lines b ON b.amount_minor = -a.amount_minor AND b.currency = a.currency
         AND b.account_id <> a.account_id AND b.voided = 0
         AND b.booked_on BETWEEN date(a.booked_on, '-3 days') AND date(a.booked_on, '+3 days')
       JOIN ledger_layer yb ON yb.line_id = b.id
       WHERE a.voided = 0 AND a.amount_minor < 0 AND NOT ${sql.literal(paired("ya"))} AND NOT ${sql.literal(paired("yb"))}
       ORDER BY a.booked_on DESC, a.seq DESC LIMIT 2000`,
    );
    const times = new Map<string, number>();
    for (const row of rows)
      for (const id of [row.out_id, row.in_id])
        times.set(String(id), (times.get(String(id)) ?? 0) + 1);
    return rows
      .filter((row) => times.get(row.out_id) === 1 && times.get(row.in_id) === 1)
      .map((row) => ({ out: row.out_id, in: row.in_id }));
  });

  const suggestedTransfers = Effect.fnUntraced(function* (): LedgerResult<TransferSuggestion[]> {
    const pairs = (yield* transferSuggestions()).slice(0, 200);
    const found = yield* entriesById(pairs.flatMap((p) => [p.out, p.in]));
    return pairs.map((p) => ({ out: found.get(p.out)!, in: found.get(p.in)! }));
  });

  /** Pairs entries as transfers: each two in different accounts, one out and the same in. */
  const pairTransfers = Effect.fnUntraced(function* (
    actor: Actor,
    pairs: readonly (readonly [string, string])[],
  ): LedgerResult<Changed<{ paired: number }>> {
    const found = yield* entriesById(pairs.flat());
    const taken = new Set<string>();
    for (const [a, b] of pairs) {
      const one = found.get(a);
      const other = found.get(b);
      if (!one || !other) return yield* notFound("The entry");
      if (one.pairedWith || other.pairedWith || taken.has(a) || taken.has(b) || a === b)
        return yield* invalid("An entry is one side of one transfer.");
      if (one.accountId === other.accountId)
        return yield* invalid("A transfer is between two accounts.");
      const same = one.currency === other.currency;
      if (
        same ? one.amountMinor + other.amountMinor !== 0 : one.amountMinor * other.amountMinor >= 0
      )
        return yield* invalid("A transfer leaves one account as it arrives in the other.");
      taken.add(a).add(b);
    }
    return yield* change(
      actor,
      () => (pairs.length === 1 ? "Paired a transfer" : `Paired ${pairs.length} transfers`),
      (record) =>
        Effect.gen(function* () {
          for (const [a, b] of pairs) yield* setPair(record, a, b, b, a);
          return { paired: pairs.length };
        }),
    );
  });

  const unpairTransfer = Effect.fnUntraced(function* (
    actor: Actor,
    id: string,
  ): LedgerResult<Changed<null>> {
    const other = (yield* toEntries([yield* entryRow(id)]))[0]!.pairedWith;
    if (!other) return yield* invalid("That entry isn't part of a transfer.");
    return yield* change(
      actor,
      () => "Unpaired a transfer",
      (record) =>
        Effect.gen(function* () {
          yield* setPair(record, id, null, other, null);
          return null;
        }),
    );
  });

  /**
   * The other side of an entry, in an account that has no statement to hold it: the cash an ATM
   * withdrawal put in the wallet. Added by hand there and paired, as one change.
   */
  const addCounterpart = Effect.fnUntraced(function* (
    actor: Actor,
    entryId: string,
    accountId: string,
  ): LedgerResult<Changed<Entry>> {
    const entry = (yield* toEntries([yield* entryRow(entryId)]))[0]!;
    if (entry.pairedWith) return yield* invalid("An entry is one side of one transfer.");
    const from = (yield* accountState(entry.accountId))!;
    const to = yield* usable(accountId);
    if (accountId === entry.accountId) return yield* invalid("A transfer is between two accounts.");
    if (to.currency !== entry.currency)
      return yield* invalid(
        `${to.name} is in ${to.currency}: add its side by hand, then pair them.`,
      );
    return yield* change(
      actor,
      () => `Recorded a transfer ${entry.amountMinor < 0 ? "to" : "from"} ${to.name}`,
      (record) =>
        Effect.gen(function* () {
          const id = newId();
          yield* insertLines(
            [
              {
                id,
                bookedOn: entry.bookedOn,
                valueOn: null,
                amountMinor: -entry.amountMinor,
                description: `${entry.amountMinor < 0 ? "From" : "To"} ${from.name}`,
                counterparty: null,
                counterpartyAccount: null,
                reference: null,
                externalId: null,
                raw: null,
              },
            ],
            {
              accountId,
              currency: to.currency,
              source: "manual",
              importId: null,
              key: null,
            },
            { categoryId: null, note: "" },
          );
          yield* record("line", id, null, yield* lineState(id));
          yield* setPair(record, entryId, id, id, entryId);
          return (yield* toEntries([yield* entryRow(id)]))[0]!;
        }),
    );
  });

  return {
    transferSuggestions,
    suggestedTransfers,
    pairTransfers,
    unpairTransfer,
    addCounterpart,
  };
}
