import { accountsAndCategories } from "./accounts-and-categories.ts";
import { entryChanges } from "./entry-changes.ts";
import { entryQueries } from "./entry-queries.ts";
import { historyQueries } from "./history.ts";
import { importFunctions } from "./imports.ts";
import { ruleFunctions } from "./rules.ts";

import { type LedgerOptions, openStore } from "./store.ts";
import { undoFunction } from "./undo.ts";

export function openCore(options: LedgerOptions = {}) {
  const store = openStore(options);
  const lists = accountsAndCategories(store);
  const history = historyQueries();
  const entries = entryQueries(store, history.entryHistory);
  const rules = ruleFunctions(store, lists, entries);

  return {
    ...store,
    ...lists,
    ...history,
    ...entries,
    ...rules,
    ...entryChanges(store, lists, entries, rules),
    ...importFunctions(store, lists, rules),
    undo: undoFunction(store, entries),
  };
}

export type Core = ReturnType<typeof openCore>;
