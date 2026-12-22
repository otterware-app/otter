import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { script } from "@otter/runtime/migrations";

// An app from before numbered migrations looks for this, on a computer moved back to it.
const SCHEMA_VERSION = "1";

/** Also brings a database from before numbered migrations here. */
export const initial = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* script(`
    CREATE TABLE IF NOT EXISTS calendar_meta (
      key   TEXT PRIMARY KEY,
      value TEXT
    );
    CREATE TABLE IF NOT EXISTS calendar_events (
      accountId  TEXT NOT NULL,
      calendarId TEXT NOT NULL,
      id         TEXT NOT NULL,
      startMs    INTEGER NOT NULL,
      endMs      INTEGER NOT NULL,
      seriesId   TEXT,
      event      TEXT NOT NULL,
      PRIMARY KEY (accountId, calendarId, id)
    );
    CREATE INDEX IF NOT EXISTS idx_calendar_events_start
      ON calendar_events (accountId, calendarId, startMs);

    CREATE TABLE IF NOT EXISTS calendar_windows (
      accountId  TEXT NOT NULL,
      calendarId TEXT NOT NULL,
      fromMs     INTEGER NOT NULL,
      toMs       INTEGER NOT NULL,
      token      TEXT,
      PRIMARY KEY (accountId, calendarId)
    );

    CREATE TABLE IF NOT EXISTS calendar_lists (
      accountId TEXT PRIMARY KEY,
      list      TEXT NOT NULL
    );
  `);
  const [version] = yield* sql`SELECT value FROM calendar_meta WHERE key = 'schemaVersion'`;
  if (version?.value === SCHEMA_VERSION) return;
  // A series kept as an event of its own came from Outlook's delta before its occurrences were
  // filled in from it: its calendar is listed again.
  // So is a calendar kept before its events said when they notify.
  const broken = `SELECT accountId, calendarId FROM calendar_events
    WHERE id = seriesId OR json_type(event, '$.reminders') IS NULL`;
  yield* script(`
    DELETE FROM calendar_windows WHERE (accountId, calendarId) IN (${broken});
    DELETE FROM calendar_events WHERE (accountId, calendarId) IN (${broken});
    INSERT OR REPLACE INTO calendar_meta (key, value) VALUES ('schemaVersion', '${SCHEMA_VERSION}');
  `);
});
