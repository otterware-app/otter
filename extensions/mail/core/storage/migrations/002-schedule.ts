import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { script } from "@otter/runtime/sql-client";

/** `serverId`: the message a server holds and sends itself (Outlook). */
export const schedule = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* script(`CREATE TABLE IF NOT EXISTS mail_schedule (
    id TEXT PRIMARY KEY, accountId TEXT NOT NULL, kind TEXT NOT NULL,
    dueAt INTEGER NOT NULL, state TEXT NOT NULL, subject TEXT NOT NULL,
    threadId TEXT, payload TEXT, error TEXT, serverId TEXT
  )`);
  const columns = yield* sql`SELECT name FROM pragma_table_info('mail_schedule')`;
  if (!columns.some((column) => column.name === "serverId"))
    yield* script("ALTER TABLE mail_schedule ADD COLUMN serverId TEXT");
  // Installed clients insert into mail_schedule positionally.
  yield* script(`
    CREATE TABLE IF NOT EXISTS mail_schedule_origins (id TEXT PRIMARY KEY, mailboxKey TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS mail_schedule_origin_cleanup AFTER DELETE ON mail_schedule
    BEGIN DELETE FROM mail_schedule_origins WHERE id = old.id; END;
  `);
});
