import * as Effect from "effect/Effect";
import { transaction, type LedgerResult, type QueryEffect } from "./sql.ts";
import { SqlClient } from "effect/sql/SqlClient";
import * as Rows from "./rows.ts";

import type { Overview } from "@otter/contracts/accounting";

import { openCore } from "./core.ts";
import { exportFunctions } from "./export.ts";
import { feedStore } from "./feed-store.ts";
import { proofFunctions } from "./proofs.ts";
import { recurringFunctions } from "./recurring.ts";

import { ENTRIES, type LedgerOptions, UNCATEGORIZED } from "./store.ts";
import { tabFunctions } from "./tabs.ts";
import { transferFunctions } from "./transfers.ts";

/**
 * A workspace's ledger over any SQLite: the core (`core.ts`, over `store.ts`) with its parts,
 * each in its own file.
 */
export function openLedger(options: LedgerOptions = {}) {
  const core = openCore(options);
  const { accounts } = core;
  const owed = tabFunctions(core);
  const proof = proofFunctions(core);
  const feed = feedStore(core);
  const transfer = transferFunctions(core);
  const recurring = recurringFunctions(core);
  const exported = exportFunctions(core, owed.tabs);

  const overview = Effect.fnUntraced(function* (): LedgerResult<Overview> {
    const sql = yield* SqlClient;
    const list = yield* accounts();
    const balances = new Map<string, number>();
    for (const a of list)
      if (!a.archived) balances.set(a.currency, (balances.get(a.currency) ?? 0) + a.balanceMinor);
    return {
      accounts: list,
      balances: [...balances].map(([currency, balanceMinor]) => ({ currency, balanceMinor })),
      uncategorized:
        Rows.count(
          yield* sql`SELECT COUNT(*) AS n FROM ${sql.literal(ENTRIES)} WHERE l.voided = 0 AND ${sql.literal(UNCATEGORIZED)}`,
        )[0]?.n ?? 0,
      transfersToPair: (yield* transfer.transferSuggestions()).length,
      proofsToMatch: (yield* proof.proofs(true)).length,
    };
  });

  // Include checks before the first write, such as duplicate detection and Undo eligibility.
  const run =
    <Args extends unknown[], A>(action: (...args: Args) => QueryEffect<A>) =>
    (...args: Args) =>
      transaction(action(...args));
  return {
    seed: run(core.seed),
    overview: run(overview),
    accounts: run(core.accounts),
    createAccount: run(core.createAccount),
    updateAccount: run(core.updateAccount),
    categories: run(core.categories),
    createCategory: run(core.createCategory),
    updateCategory: run(core.updateCategory),
    tabs: run(owed.tabs),
    createTab: run(owed.createTab),
    updateTab: run(owed.updateTab),
    entries: run(core.entries),
    entry: run(core.entry),
    createEntry: run(core.createEntry),
    amendEntry: run(core.amendEntry),
    removeEntry: run(core.removeEntry),
    annotate: run(core.annotate),
    previewImport: run(core.previewImport),
    importLines: run(core.importLines),
    imports: run(core.imports),
    history: run(core.history),
    changes: run(core.changes),
    undo: run(core.undo),
    proofs: run(proof.proofs),
    proof: run(proof.proof),
    addProof: run(proof.addProof),
    describeProof: run(proof.describeProof),
    proofMatches: run(proof.proofMatches),
    matchProofs: run(proof.matchProofs),
    removeProof: run(proof.removeProof),
    feeds: run(feed.feeds),
    feedAccess: run(feed.feedAccess),
    saveFeed: run(feed.saveFeed),
    feedSynced: run(feed.feedSynced),
    removeFeed: run(feed.removeFeed),
    accountByNumber: run(feed.accountByNumber),
    rules: run(core.rules),
    previewRule: run(core.previewRule),
    createRule: run(core.createRule),
    removeRule: run(core.removeRule),
    suggestedTransfers: run(transfer.suggestedTransfers),
    forecast: run(recurring.forecast),
    setRecurring: run(recurring.setRecurring),
    pairTransfers: run(transfer.pairTransfers),
    unpairTransfer: run(transfer.unpairTransfer),
    addCounterpart: run(transfer.addCounterpart),
    exportCsv: run(exported.exportCsv),
    exportAll: run(exported.exportAll),
  };
}

export type Ledger = ReturnType<typeof openLedger>;
