import type { Account, Actor, Category, WorkspaceKind } from "@otter/contracts/accounting";

import { DEFAULT_CATEGORIES } from "./categories.ts";
import { meta, setMeta, type SqlRow } from "./sql.ts";
import {
  type AccountPatch,
  type AccountState,
  type CategoryPatch,
  type CategoryState,
  type Changed,
  type NewAccount,
  type NewCategory,
  type Store,
  int,
  invalid,
  notFound,
  same,
  text,
} from "./store.ts";

export function accountsAndCategories(store: Store) {
  const { sql, change, newId, accountState, applyAccount, categoryState, applyCategory } = store;

  function toAccount(row: SqlRow): Account {
    return {
      id: String(row.id),
      name: String(row.name),
      kind: row.kind as Account["kind"],
      currency: String(row.currency),
      institution: text(row.institution),
      number: text(row.number),
      openingMinor: int(row.opening_minor),
      archived: row.archived === 1,
      balanceMinor: int(row.opening_minor) + int(row.total),
      entryCount: int(row.entries),
      lastBookedOn: text(row.last),
    };
  }

  function accounts(): Account[] {
    return sql
      .all(
        `SELECT a.*, t.total, t.entries, t.last FROM ledger_accounts a
         LEFT JOIN (
           SELECT account_id, SUM(amount_minor) AS total, COUNT(*) AS entries, MAX(booked_on) AS last
           FROM ledger_lines WHERE voided = 0 GROUP BY account_id
         ) t ON t.account_id = a.id
         WHERE a.removed = 0 ORDER BY a.archived, a.position`,
      )
      .map(toAccount);
  }

  const account = (id: string) => {
    const found = accounts().find((a) => a.id === id);
    if (!found) throw notFound("The account");
    return found;
  };

  function usable(accountId: string): AccountState {
    const found = accountState(accountId);
    if (!found) throw notFound("The account");
    if (found.archived) throw invalid(`${found.name} is archived.`);
    return found;
  }

  function createAccount(actor: Actor, input: NewAccount): Changed<Account> {
    return change(
      actor,
      (a) => `Added the account ${a.name}`,
      (record) => {
        const id = newId();
        const state: AccountState = { ...input, archived: false };
        applyAccount(id, state);
        record("account", id, null, state);
        return account(id);
      },
    );
  }

  function updateAccount(actor: Actor, id: string, patch: AccountPatch): Changed<Account> {
    const before = accountState(id);
    if (!before) throw notFound("The account");
    const after = { ...before, ...patch };
    return change(
      actor,
      () =>
        patch.archived === undefined || patch.archived === before.archived
          ? `Edited the account ${after.name}`
          : `${patch.archived ? "Archived" : "Restored"} the account ${after.name}`,
      (record) => {
        if (same(before, after)) return account(id);
        applyAccount(id, after);
        record("account", id, before, after);
        return account(id);
      },
    );
  }

  function categories(): Category[] {
    return sql
      .all("SELECT * FROM ledger_categories WHERE removed = 0 ORDER BY archived, position")
      .map((row) => ({
        id: String(row.id),
        parentId: text(row.parent_id),
        name: String(row.name),
        kind: row.kind as Category["kind"],
        archived: row.archived === 1,
      }));
  }

  const category = (id: string) => {
    const found = categoryState(id);
    if (!found) throw notFound("The category");
    return { id, ...found };
  };

  /** Two levels: a category, and its subcategories, which are its kind. */
  function parentOf(parentId: string | null, self?: string): CategoryState | null {
    if (!parentId) return null;
    const parent = categoryState(parentId);
    if (!parent || parentId === self) throw invalid("Choose another parent category.");
    if (parent.parentId) throw invalid("A subcategory can't have subcategories of its own.");
    return parent;
  }

  function createCategory(actor: Actor, input: NewCategory): Changed<Category> {
    const parent = parentOf(input.parentId);
    return change(
      actor,
      (c) => `Added the category ${c.name}`,
      (record) => {
        const id = newId();
        const state: CategoryState = {
          parentId: input.parentId,
          name: input.name,
          kind: parent?.kind ?? input.kind,
          archived: false,
        };
        applyCategory(id, state);
        record("category", id, null, state);
        return { id, ...state };
      },
    );
  }

  function updateCategory(actor: Actor, id: string, patch: CategoryPatch): Changed<Category> {
    const before = categoryState(id);
    if (!before) throw notFound("The category");
    const after = { ...before, ...patch };
    if (patch.parentId !== undefined && patch.parentId !== before.parentId) {
      const parent = parentOf(patch.parentId, id);
      if (
        parent &&
        sql.all(
          "SELECT 1 FROM ledger_categories WHERE parent_id = ? AND removed = 0 LIMIT 1",
          id,
        )[0]
      )
        throw invalid("A category with subcategories can't become one.");
      if (parent) after.kind = parent.kind;
    }
    return change(
      actor,
      () => `Edited the category ${after.name}`,
      (record) => {
        if (same(before, after)) return { id, ...before };
        applyCategory(id, after);
        record("category", id, before, after);
        return { id, ...after };
      },
    );
  }

  /** A new workspace's categories, once. */
  function seed(kind: WorkspaceKind): void {
    if (meta(sql, "seeded")) return;
    sql.atomic(() => {
      for (const top of DEFAULT_CATEGORIES[kind]) {
        const id = newId();
        applyCategory(id, { parentId: null, name: top.name, kind: top.kind, archived: false });
        for (const name of top.children ?? [])
          applyCategory(newId(), { parentId: id, name, kind: top.kind, archived: false });
      }
      setMeta(sql, "seeded", "1");
    });
  }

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
