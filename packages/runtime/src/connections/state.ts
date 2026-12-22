import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { databaseOf, script } from "../sql-client.ts";

const database = databaseOf("connections", {
  "001_initial": script("CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT)"),
});
const readValue = S.decodeUnknownEffect(S.Array(S.Struct({ value: S.NullOr(S.String) })));

export const getKv = Effect.fnUntraced(function* (key: string) {
  const sql = yield* database;
  const [row] = yield* readValue(yield* sql`SELECT value FROM kv WHERE key = ${key}`);
  return row?.value ?? null;
});

export const setKv = Effect.fnUntraced(function* (key: string, value: string) {
  const sql = yield* database;
  yield* sql`INSERT INTO kv (key, value) VALUES (${key}, ${value})
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`;
});

// An invitation names the source mailbox in the key and its destination in the value.
// Either resource can be removed without the other on this device.
export const removeCalendarLinks = Effect.fnUntraced(function* (accountId: string) {
  const sql = yield* database;
  const keys = [`googleCalendarChannels:${accountId}`, `outlookCalendarSubscription:${accountId}`];
  yield* sql`DELETE FROM kv
    WHERE ${sql.in("key", keys)} OR instr(key, ${`invite-added:${accountId}:`}) = 1
      OR (instr(key, 'invite-added:') = 1 AND
          CASE WHEN json_valid(value) THEN json_extract(value, '$.accountId') END = ${accountId})`;
});
