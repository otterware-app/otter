import * as Effect from "effect/Effect";
import type { LedgerResult } from "./sql.ts";
import { SqlClient } from "effect/sql/SqlClient";
import * as Rows from "./rows.ts";

import type { Account, Actor, Category, WorkspaceKind } from "@otter/contracts/accounting";

import { DEFAULT_CATEGORIES } from "./categories.ts";
import { meta, setMeta } from "./sql.ts";
import {
  type AccountPatch,
  type AccountState,
  type CategoryPatch,
  type CategoryState,
  type Changed,
  type NewAccount,
  type NewCategory,
  type Store,
  invalid,
  notFound,
  same,
} from "./store.ts";

export function accountsAndCategories(store: Store) {
  const { change, newId, accountState, applyAccount, categoryState, applyCategory } = store;

  function toAccount(row: Rows.Balance): Account {
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      currency: row.currency,
      institution: row.institution,
      number: row.number,
      openingMinor: row.opening_minor,
      archived: row.archived === 1,
      balanceMinor: row.opening_minor + (row.total ?? 0),
      entryCount: row.entries ?? 0,
      lastBookedOn: row.last,
    };
  }

  const accounts = Effect.fnUntraced(function* (): LedgerResult<Account[]> {
    const sql = yield* SqlClient;
    return Rows.balance(
      yield* sql`SELECT a.*, t.total, t.entries, t.last FROM ledger_accounts a
         LEFT JOIN (
           SELECT account_id, SUM(amount_minor) AS total, COUNT(*) AS entries, MAX(booked_on) AS last
           FROM ledger_lines WHERE voided = 0 GROUP BY account_id
         ) t ON t.account_id = a.id
         WHERE a.removed = 0 ORDER BY a.archived, a.position`,
    ).map(toAccount);
  });

  const account = (id: string) =>
    Effect.gen(function* () {
      const found = (yield* accounts()).find((a) => a.id === id);
      if (!found) return yield* notFound("The account");
      return found;
    });

  const usable = Effect.fnUntraced(function* (accountId: string): LedgerResult<AccountState> {
    const found = yield* accountState(accountId);
    if (!found) return yield* notFound("The account");
    if (found.archived) return yield* invalid(`${found.name} is archived.`);
    return found;
  });

  const createAccount = Effect.fnUntraced(function* (
    actor: Actor,
    input: NewAccount,
  ): LedgerResult<Changed<Account>> {
    return yield* change<Account>(
      actor,
      (a) => `Added the account ${a.name}`,
      (record) =>
        Effect.gen(function* () {
          const id = newId();
          const state: AccountState = { ...input, archived: false };
          yield* applyAccount(id, state);
          yield* record("account", id, null, state);
          return yield* account(id);
        }),
    );
  });

  const updateAccount = Effect.fnUntraced(function* (
    actor: Actor,
    id: string,
    patch: AccountPatch,
  ): LedgerResult<Changed<Account>> {
    const before = yield* accountState(id);
    if (!before) return yield* notFound("The account");
    const after = { ...before, ...patch };
    return yield* change(
      actor,
      () =>
        patch.archived === undefined || patch.archived === before.archived
          ? `Edited the account ${after.name}`
          : `${patch.archived ? "Archived" : "Restored"} the account ${after.name}`,
      (record) =>
        Effect.gen(function* () {
          if (same(before, after)) return yield* account(id);
          yield* applyAccount(id, after);
          yield* record("account", id, before, after);
          return yield* account(id);
        }),
    );
  });

  const categories = Effect.fnUntraced(function* (): LedgerResult<Category[]> {
    const sql = yield* SqlClient;
    return Rows.category(
      yield* sql`SELECT * FROM ledger_categories WHERE removed = 0 ORDER BY archived, position`,
    ).map((row) => ({
      id: row.id,
      parentId: row.parent_id,
      name: row.name,
      kind: row.kind,
      archived: row.archived === 1,
    }));
  });

  const category = (id: string) =>
    Effect.gen(function* () {
      const found = yield* categoryState(id);
      if (!found) return yield* notFound("The category");
      return { id, ...found };
    });

  /** Two levels: a category, and its subcategories, which are its kind. */
  const parentOf = Effect.fnUntraced(function* (
    parentId: string | null,
    self?: string,
  ): LedgerResult<CategoryState | null> {
    if (!parentId) return null;
    const parent = yield* categoryState(parentId);
    if (!parent || parentId === self) return yield* invalid("Choose another parent category.");
    if (parent.parentId)
      return yield* invalid("A subcategory can't have subcategories of its own.");
    return parent;
  });

  const createCategory = Effect.fnUntraced(function* (
    actor: Actor,
    input: NewCategory,
  ): LedgerResult<Changed<Category>> {
    const parent = yield* parentOf(input.parentId);
    return yield* change<Category>(
      actor,
      (c) => `Added the category ${c.name}`,
      (record) =>
        Effect.gen(function* () {
          const id = newId();
          const state: CategoryState = {
            parentId: input.parentId,
            name: input.name,
            kind: parent?.kind ?? input.kind,
            archived: false,
          };
          yield* applyCategory(id, state);
          yield* record("category", id, null, state);
          return { id, ...state };
        }),
    );
  });

  const updateCategory = Effect.fnUntraced(function* (
    actor: Actor,
    id: string,
    patch: CategoryPatch,
  ): LedgerResult<Changed<Category>> {
    const sql = yield* SqlClient;
    const before = yield* categoryState(id);
    if (!before) return yield* notFound("The category");
    const after = { ...before, ...patch };
    if (patch.parentId !== undefined && patch.parentId !== before.parentId) {
      const parent = yield* parentOf(patch.parentId, id);
      if (
        parent &&
        Rows.exists(
          yield* sql`SELECT 1 FROM ledger_categories WHERE parent_id = ${id} AND removed = 0 LIMIT 1`,
        )[0]
      )
        return yield* invalid("A category with subcategories can't become one.");
      if (parent) after.kind = parent.kind;
    }
    return yield* change(
      actor,
      () => `Edited the category ${after.name}`,
      (record) =>
        Effect.gen(function* () {
          if (same(before, after)) return { id, ...before };
          yield* applyCategory(id, after);
          yield* record("category", id, before, after);
          return { id, ...after };
        }),
    );
  });

  /** A new workspace's categories, once. */
  const seed = Effect.fnUntraced(function* (kind: WorkspaceKind): LedgerResult<void> {
    if (yield* meta("seeded")) return;

    const sql = yield* SqlClient;
    const categories = DEFAULT_CATEGORIES[kind].flatMap(({ name, kind, children }) => {
      const id = newId();
      return [
        { id, parent: null, name, kind },
        ...(children ?? []).map((name) => ({ id: newId(), parent: id, name, kind })),
      ];
    });
    yield* sql`INSERT INTO ledger_categories (id, parent_id, name, kind, archived, position)
      SELECT value ->> 'id', value ->> 'parent', value ->> 'name', value ->> 'kind', 0,
        (SELECT COALESCE(MAX(position), 0) FROM ledger_categories) + key + 1
      FROM json_each(${JSON.stringify(categories)}) WHERE true ORDER BY key
      ON CONFLICT (id) DO UPDATE SET parent_id = excluded.parent_id, name = excluded.name,
        kind = excluded.kind, archived = excluded.archived, removed = 0`;
    yield* setMeta("seeded", "1");
  });

  return {
    accounts,
    account,
    usable,
    createAccount,
    updateAccount,
    categories,
    category,
    createCategory,
    updateCategory,
    seed,
  };
}

export type AccountsAndCategories = ReturnType<typeof accountsAndCategories>;
