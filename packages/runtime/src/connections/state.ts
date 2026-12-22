import { script } from "../migrations.ts";
import { databaseFor } from "../sqlite.ts";

const getDb = databaseFor("connections", {
  "001_initial": script("CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT)"),
});

export function getKv(key: string): string | null {
  const d = getDb();
  const row = d.prepare("SELECT value FROM kv WHERE key = ?").get(key) as unknown as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

export function setKv(key: string, value: string): void {
  const d = getDb();
  d.prepare(
    "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(key, value);
}

// An invitation names the source mailbox in the key and its destination in the value.
// Either resource can be removed without the other on this device.
export function removeCalendarLinks(accountId: string) {
  getDb()
    .prepare(`DELETE FROM kv
    WHERE key IN (?,?) OR instr(key, ?) = 1
       OR (instr(key, 'invite-added:') = 1 AND
           CASE WHEN json_valid(value) THEN json_extract(value, '$.accountId') END = ?)`)
    .run(
      `googleCalendarChannels:${accountId}`,
      `outlookCalendarSubscription:${accountId}`,
      `invite-added:${accountId}:`,
      accountId,
    );
}
