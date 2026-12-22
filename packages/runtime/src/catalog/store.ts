import * as S from "effect/Schema";
import * as Option from "effect/Option";
import {
  CATALOG_LIMITS,
  installedExtension,
  packageId,
  storedInstallation,
  type CatalogMatch,
  type CatalogRecord,
} from "@otterware/sdk/host";
import { platform } from "../platform.ts";
import { script } from "../migrations.ts";
import { databaseFor, stmt, transaction } from "../sqlite.ts";
import { UserError } from "../logger.ts";

const catalogDb = databaseFor("catalog", {
  "001_initial": script(`
    CREATE TABLE IF NOT EXISTS extension_catalog (
      owner TEXT PRIMARY KEY, revision INTEGER NOT NULL, installs TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS extension_items (
      owner TEXT NOT NULL, extension TEXT NOT NULL, connection TEXT NOT NULL,
      id TEXT PRIMARY KEY, title TEXT NOT NULL, folded TEXT NOT NULL, completed INTEGER NOT NULL, created INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS extension_connection ON extension_items(owner, extension, connection, created);
  `),
});

export type Installation = typeof storedInstallation.Type;
export type CatalogState = {
  owner: string;
  revision: number;
  installs: Installation[];
  unavailable: Map<string, { key: string; record: unknown; count: number }>;
};
export type Target = { id: string; connectionId: string };

export const changed = () =>
  new UserError("The extensions on this device changed. Refresh and try again.");

export function clearCatalog() {
  const db = platform().database();
  const tables = stmt(
    db,
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('extension_items','extension_catalog')",
  ).all();
  if (tables.some(({ name }) => name === "extension_items")) db.exec("DELETE FROM extension_items");
  if (tables.some(({ name }) => name === "extension_catalog"))
    db.exec("DELETE FROM extension_catalog");
}

const readPrevious = S.decodeUnknownOption(installedExtension.fields.previous, {
  onExcessProperty: "error",
});
const readInstallation = S.decodeUnknownOption(storedInstallation, { onExcessProperty: "error" });
const readId = S.decodeUnknownOption(packageId);
function installation(id: string, record: unknown) {
  if (!record || typeof record !== "object" || !("previous" in record)) return;
  // A rollback candidate must pass today's contract independently of the active release.
  const rollback = Option.getOrUndefined(readPrevious(record.previous));
  const previous = rollback?.otter.id === id ? rollback : null;
  const current = Option.getOrUndefined(readInstallation({ ...record, previous }));
  if (current?.release.otter.id === id) return current;
}

export function readState(owner: string): CatalogState {
  const row = stmt(
    catalogDb(),
    "SELECT revision, installs FROM extension_catalog WHERE owner = ?",
  ).get(owner);
  const state: CatalogState = {
    owner,
    revision: Number(row?.revision ?? 0),
    installs: [],
    unavailable: new Map(),
  };
  if (!row) return state;
  try {
    const records: unknown = JSON.parse(String(row.installs));
    if (!records || typeof records !== "object" || Array.isArray(records))
      throw new Error("Invalid installation index.");
    const entries = Object.entries(records);
    if (entries.length > CATALOG_LIMITS.installations) throw new Error("Too many installations.");
    for (const [key, record] of entries) {
      const id = Option.getOrUndefined(readId(key));
      const current = id && installation(id, record);
      if (current) {
        state.installs.push(current);
      } else {
        const row = stmt(
          catalogDb(),
          "SELECT count(*) AS total FROM extension_items WHERE owner=? AND extension=?",
        ).get(owner, key);
        // Keep damaged keys out of the UI. Only a removal at this revision accepts the alias.
        state.unavailable.set(id ?? `unreadable-${state.unavailable.size + 1}`, {
          key,
          record,
          count: Number(row?.total ?? 0),
        });
      }
    }
    return state;
  } catch {
    throw new UserError("Could not read the extensions on this device.");
  }
}

export function readRevision(owner: string) {
  const row = stmt(catalogDb(), "SELECT revision FROM extension_catalog WHERE owner = ?").get(
    owner,
  );
  return Number(row?.revision ?? 0);
}

export function commit<A>(state: CatalogState, edit: () => A): A {
  const db = catalogDb();
  return transaction(db, () => {
    if (readRevision(state.owner) !== state.revision) throw changed();
    const result = edit();
    const records: Record<string, unknown> = Object.create(null);
    for (const install of state.installs) records[install.release.otter.id] = install;
    for (const { key, record } of state.unavailable.values()) records[key] = record;
    stmt(
      db,
      `INSERT INTO extension_catalog(owner,revision,installs) VALUES(?,?,?)
      ON CONFLICT(owner) DO UPDATE SET revision=excluded.revision, installs=excluded.installs`,
    ).run(state.owner, ++state.revision, JSON.stringify(records));
    return result;
  });
}

export function removeItems(owner: string, id: string, connection?: string) {
  const where = "DELETE FROM extension_items WHERE owner = ? AND extension = ?";
  if (connection) stmt(catalogDb(), where + " AND connection = ?").run(owner, id, connection);
  else stmt(catalogDb(), where).run(owner, id);
}

function item(row: Record<string, unknown>): CatalogRecord {
  return {
    id: String(row.id),
    title: String(row.title),
    completed: !!row.completed,
    createdAt: Number(row.created),
  };
}

const fold = (text: string) => text.normalize("NFC").toLowerCase();

export function matches(
  owner: string,
  id: string,
  connections: string[],
  query: string,
  limit: number,
): CatalogMatch[] {
  if (!connections.length) return [];
  const slots = connections.map(() => "?").join(",");
  const rows = stmt(
    catalogDb(),
    `SELECT connection, id, title, completed, created FROM extension_items
    WHERE owner=? AND extension=? AND connection IN (${slots}) AND instr(folded,?)>0
    ORDER BY created DESC, rowid DESC LIMIT ?`,
  ).all(owner, id, ...connections, fold(query.trim()), limit);
  return rows.map((row) => ({ connectionId: String(row.connection), record: item(row) }));
}

export function list(
  owner: string,
  target: Target,
  query = "",
  limit: number = CATALOG_LIMITS.records,
) {
  return matches(owner, target.id, [target.connectionId], query, limit).map(({ record }) => record);
}

export function create(owner: string, target: Target, title: string): CatalogRecord {
  const id = crypto.randomUUID();
  const createdAt = Date.now();
  stmt(
    catalogDb(),
    `INSERT INTO extension_items(owner,extension,connection,id,title,folded,completed,created)
    VALUES(?,?,?,?,?,?,0,?)`,
  ).run(owner, target.id, target.connectionId, id, title, fold(title), createdAt);
  return { id, title, completed: false, createdAt };
}

export function complete(owner: string, target: Target, id: string, completed: boolean) {
  const db = catalogDb();
  const key = " WHERE owner=? AND extension=? AND connection=? AND id=?";
  const params = [owner, target.id, target.connectionId, id];
  const row = stmt(db, "SELECT id, title, created FROM extension_items" + key).get(...params);
  if (!row) throw new UserError("This item no longer exists.");
  stmt(db, "UPDATE extension_items SET completed=?" + key).run(+completed, ...params);
  return item({ ...row, completed });
}
