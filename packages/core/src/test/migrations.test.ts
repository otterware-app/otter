import { readFileSync } from "node:fs";
import * as Effect from "effect/Effect";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vite-plus/test";

import { getList } from "@otter/extension-calendar/core/calendar-store";
import { getDb } from "@otter/extension-mail/core/storage/database";
import * as mail from "@otter/extension-mail/core/storage/mail-store";
import { readRevision } from "@otter/runtime/catalog/store";
import { getKv } from "@otter/runtime/connections/state";
import { accountDb, state } from "@otter/runtime/identity/account-store";
import { databaseOf, makeSqlClient, migrate, script } from "@otter/runtime/sql-client";
import { type Platform, type SqlDatabase } from "@otter/runtime/platform";
import { openTestHost } from "@otter/runtime/test-host";

const OWNERS = ["account", "calendar", "catalog", "connections", "mail"];
const before = readFileSync(new URL("./fixtures/before-migrations.sql", import.meta.url), "utf8");

const opened: DatabaseSync[] = [];
let release: (() => void) | undefined;
function open(seed = "") {
  release?.();
  const db = new DatabaseSync(":memory:");
  opened.push(db);
  db.exec(seed);
  release = openTestHost({
    database: () => db as unknown as SqlDatabase,
    broadcast: () => {},
    log: () => {},
  } as unknown as Platform);
  return db;
}
afterEach(() => {
  release?.();
  release = undefined;
  for (const db of opened.splice(0)) db.close();
});

const useEveryStore = () =>
  Effect.runSync(
    Effect.all([getDb, accountDb, getKv("any"), readRevision("any"), getList("any")], {
      discard: true,
    }),
  );

const tables = (db: DatabaseSync) =>
  db
    .prepare(
      "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => ({ ...row, sql: String(row.sql).replace(/\s+/g, " ") }));
const ran = (db: DatabaseSync, owner: string) =>
  db
    .prepare(`SELECT migration_id AS id, name FROM ${owner}_migrations ORDER BY id`)
    .all()
    .map((row) => `${row.id} ${row.name}`);

it("opens a database from before numbered migrations with its contents, as a new one is laid out", () => {
  const db = open(`${before}
    INSERT INTO messages (accountId, id, threadId, subject, date, bodyText, detailFetched)
      VALUES ('me', 'kept', 'kept', 'Quarterly plan', 1, 'Hello', 1);
    INSERT INTO message_labels VALUES ('me', 'kept', 'INBOX');
    INSERT INTO mail_schedule VALUES ('queued', 'me', 'send', 1, 'pending', 'Later', NULL, '{}', NULL, 'held');
    INSERT INTO agent_sync_state VALUES ('user', '"someone"');
    INSERT INTO calendar_lists VALUES ('me', '{"calendars":[],"syncedAt":5}');
    INSERT INTO extension_catalog VALUES ('any', 7, '[]');
    INSERT INTO kv VALUES ('any', 'kept');`);
  useEveryStore();

  expect(Effect.runSync(mail.getThreadsPage("me", "INBOX", 0, 10)).messages).toMatchObject([
    { id: "kept" },
  ]);
  expect(Effect.runSync(mail.searchMessages("quarterly", "me", 0, 10)).messages).toMatchObject([
    { id: "kept" },
  ]);
  expect(db.prepare("SELECT detailFetched FROM messages").get()).toEqual({ detailFetched: 1 });
  expect(db.prepare("SELECT serverId FROM mail_schedule").get()).toEqual({ serverId: "held" });
  expect(Effect.runSync(state("user"))).toBe("someone");
  expect(Effect.runSync(getList("me"))).toMatchObject({ syncedAt: 5 });
  expect(Effect.runSync(readRevision("any"))).toBe(7);
  expect(Effect.runSync(getKv("any"))).toBe("kept");

  const upgraded = tables(db);
  const fresh = open();
  useEveryStore();
  expect(upgraded).toEqual(tables(fresh));
  for (const owner of OWNERS) expect(ran(db, owner)).toEqual(ran(fresh, owner));
});

it("leaves an app from before numbered migrations nothing to redo", () => {
  const db = open();
  useEveryStore();
  expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: 3 });
  expect(db.prepare("SELECT value FROM calendar_meta WHERE key = 'schemaVersion'").get()).toEqual({
    value: "1",
  });
});

it("runs only the migrations a database hasn't had, in number order", () => {
  const db = open();
  const sql = makeSqlClient(db as unknown as SqlDatabase);
  const first = script("CREATE TABLE notes (id INTEGER); INSERT INTO notes VALUES (1);");
  Effect.runSync(migrate(sql, "notes", { "001_initial": first }));
  Effect.runSync(
    migrate(sql, "notes", {
      "010_second": script("INSERT INTO notes (id, body) VALUES (2, 'x');"),
      "002_body": script("ALTER TABLE notes ADD COLUMN body TEXT;"),
      "001_initial": first,
    }),
  );
  expect(ran(db, "notes")).toEqual(["1 initial", "2 body", "10 second"]);
  expect(db.prepare("SELECT * FROM notes").all()).toEqual([
    { id: 1, body: null },
    { id: 2, body: "x" },
  ]);
});

it("undoes every migration of a run when one fails, and runs them again next time", () => {
  const db = open();
  const sql = makeSqlClient(db as unknown as SqlDatabase);
  const table = script("CREATE TABLE notes (id INTEGER);");
  expect(() =>
    Effect.runSync(
      migrate(sql, "notes", {
        "001_initial": table,
        "002_broken": script("INSERT INTO nowhere VALUES (1);"),
      }),
    ),
  ).toThrow("nowhere");
  expect(
    db
      .prepare("SELECT name FROM sqlite_master")
      .all()
      .map((row) => row.name),
  ).toEqual(["notes_migrations"]);
  Effect.runSync(migrate(sql, "notes", { "001_initial": table }));
  expect(ran(db, "notes")).toEqual(["1 initial"]);
});

it("runs inside another store's transaction", () => {
  const db = open();
  const other = databaseOf("notes", { "001_initial": script("CREATE TABLE notes (id INTEGER);") });
  Effect.runSync(Effect.flatMap(other, (sql) => sql.withTransaction(accountDb)));
  expect(ran(db, "account")).toEqual(["1 initial"]);
});
