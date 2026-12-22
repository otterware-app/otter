import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import * as Option from "effect/Option";
import { recordKey } from "@otter/contracts/formats";
import {
  CATALOG_LIMITS,
  installedExtension,
  packageId,
  storedInstallation,
  type CatalogMatch,
  type CatalogRecord,
} from "@otterware/sdk/host";
import { databaseOf, hasTable, script } from "../sql-client.ts";
import { UserError } from "../logger.ts";

const catalogDb = databaseOf("catalog", {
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
/** The items to delete: a connection's, or all of an extension's. */
export type Removal = { id: string; connectionId?: string };
export type Target = { id: string; connectionId: string };

export const changed = () =>
  new UserError("The extensions on this device changed. Refresh and try again.");

export const clearCatalog = Effect.gen(function* () {
  // Phones have no catalog, nor its tables.
  if (!(yield* hasTable("extension_catalog"))) return;
  const sql = yield* catalogDb;
  yield* sql`DELETE FROM extension_items`;
  yield* sql`DELETE FROM extension_catalog`;
});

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

const readCatalog = S.decodeUnknownEffect(
  S.Array(
    S.Struct({ revision: S.Finite, installs: S.fromJsonString(S.Record(recordKey, S.Unknown)) }),
  ),
);
const readCount = S.decodeUnknownEffect(S.Tuple([S.Struct({ total: S.Finite })]));

export const readState = Effect.fnUntraced(function* (owner: string) {
  const sql = yield* catalogDb;
  const state: CatalogState = { owner, revision: 0, installs: [], unavailable: new Map() };
  const rows = yield* sql`SELECT revision, installs FROM extension_catalog WHERE owner = ${owner}`;
  return yield* Effect.gen(function* () {
    const [row] = yield* readCatalog(rows);
    if (!row) return state;
    state.revision = row.revision;
    const entries = Object.entries(row.installs);
    if (entries.length > CATALOG_LIMITS.installations)
      return yield* Effect.fail(new Error("Too many installations."));
    for (const [key, record] of entries) {
      const id = Option.getOrUndefined(readId(key));
      const current = id && installation(id, record);
      if (current) {
        state.installs.push(current);
      } else {
        const [{ total }] = yield* readCount(
          yield* sql`SELECT count(*) AS total FROM extension_items WHERE owner = ${owner} AND extension = ${key}`,
        );
        // Keep damaged keys out of the UI. Only a removal at this revision accepts the alias.
        state.unavailable.set(id ?? `unreadable-${state.unavailable.size + 1}`, {
          key,
          record,
          count: total,
        });
      }
    }
    return state;
  }).pipe(Effect.mapError(() => new UserError("Could not read the extensions on this device.")));
});

const readRevisions = S.decodeUnknownEffect(S.Array(S.Struct({ revision: S.Finite })));

export const readRevision = Effect.fnUntraced(function* (owner: string) {
  const sql = yield* catalogDb;
  const [row] = yield* readRevisions(
    yield* sql`SELECT revision FROM extension_catalog WHERE owner = ${owner}`,
  );
  return row?.revision ?? 0;
});

export const commit = Effect.fnUntraced(function* <A>(
  state: CatalogState,
  edit: Effect.Effect<A, Error>,
) {
  const sql = yield* catalogDb;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      if ((yield* readRevision(state.owner)) !== state.revision)
        return yield* Effect.fail(changed());
      const result = yield* edit;
      const records: Record<string, unknown> = Object.create(null);
      for (const install of state.installs) records[install.release.otter.id] = install;
      for (const { key, record } of state.unavailable.values()) records[key] = record;
      const row = {
        owner: state.owner,
        revision: ++state.revision,
        installs: JSON.stringify(records),
      };
      yield* sql`INSERT INTO extension_catalog ${sql.insert(row)}
        ON CONFLICT(owner) DO UPDATE SET revision = excluded.revision, installs = excluded.installs`;
      return result;
    }),
  );
});

export const removeItems = Effect.fnUntraced(function* (
  owner: string,
  { id, connectionId }: Removal,
) {
  const sql = yield* catalogDb;
  yield* sql`DELETE FROM extension_items WHERE owner = ${owner} AND extension = ${id}
    ${connectionId ? sql`AND connection = ${connectionId}` : sql``}`;
});

const readItems = S.decodeUnknownEffect(
  S.Array(
    S.Struct({
      connection: S.String,
      id: S.String,
      title: S.String,
      completed: S.Finite,
      created: S.Finite,
    }),
  ),
);
type ItemRow = Effect.Success<ReturnType<typeof readItems>>[number];

const item = ({ id, title, completed, created }: ItemRow): CatalogRecord => ({
  id,
  title,
  completed: completed !== 0,
  createdAt: created,
});

const fold = (text: string) => text.normalize("NFC").toLowerCase();

export const matches = Effect.fnUntraced(function* (
  owner: string,
  id: string,
  connections: string[],
  query: string,
  limit: number,
) {
  if (!connections.length) return [];
  const sql = yield* catalogDb;
  const rows = yield* readItems(
    yield* sql`SELECT connection, id, title, completed, created FROM extension_items
      WHERE owner = ${owner} AND extension = ${id} AND ${sql.in("connection", connections)}
        AND instr(folded, ${fold(query.trim())}) > 0
      ORDER BY created DESC, rowid DESC LIMIT ${limit}`,
  );
  return rows.map((row): CatalogMatch => ({ connectionId: row.connection, record: item(row) }));
});

export const list = (
  owner: string,
  target: Target,
  query = "",
  limit: number = CATALOG_LIMITS.records,
) =>
  Effect.map(matches(owner, target.id, [target.connectionId], query, limit), (found) =>
    found.map(({ record }) => record),
  );

export const create = Effect.fnUntraced(function* (owner: string, target: Target, title: string) {
  const sql = yield* catalogDb;
  const row: ItemRow = {
    connection: target.connectionId,
    id: crypto.randomUUID(),
    title,
    completed: 0,
    created: Date.now(),
  };
  yield* sql`INSERT INTO extension_items
    ${sql.insert({ owner, extension: target.id, folded: fold(title), ...row })}`;
  return item(row);
});

export const complete = Effect.fnUntraced(function* (
  owner: string,
  target: Target,
  id: string,
  completed: boolean,
) {
  const sql = yield* catalogDb;
  const [row] = yield* readItems(
    yield* sql`UPDATE extension_items SET completed = ${+completed}
      WHERE owner = ${owner} AND extension = ${target.id}
        AND connection = ${target.connectionId} AND id = ${id}
      RETURNING connection, id, title, completed, created`,
  );
  if (!row) return yield* Effect.fail(new UserError("This item no longer exists."));
  return item(row);
});
