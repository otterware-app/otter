import { getDb, inTransaction } from "./database.ts";
import { parseLabelIds } from "./rows.ts";

export function filterUnknownIds(accountId: string, ids: string[]): string[] {
  if (ids.length === 0) return [];
  const d = getDb();
  const known = new Set<string>();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const rows = d
      .prepare(
        `SELECT id FROM messages WHERE accountId = ? AND id IN (${chunk.map(() => "?").join(", ")})`,
      )
      .all(accountId, ...chunk) as unknown as { id: string }[];
    for (const r of rows) known.add(r.id);
  }
  return ids.filter((id) => !known.has(id));
}

export function getAllMessageLabels(accountId: string): Map<string, string[]> {
  const rows = getDb()
    .prepare("SELECT id, labelIds FROM messages WHERE accountId = ?")
    .all(accountId) as unknown as { id: string; labelIds: string }[];
  return new Map(rows.map((r) => [r.id, parseLabelIds(r.labelIds)]));
}

export function getMessageDates(accountId: string, ids: string[]): { id: string; date: number }[] {
  if (ids.length === 0) return [];
  const d = getDb();
  const out: { id: string; date: number }[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    out.push(
      ...(d
        .prepare(
          `SELECT id, date FROM messages WHERE accountId = ? AND id IN (${chunk.map(() => "?").join(", ")})`,
        )
        .all(accountId, ...chunk) as unknown as { id: string; date: number }[]),
    );
  }
  return out;
}

export function countAllMessages(accountId: string): number {
  const d = getDb();
  const row = d
    .prepare("SELECT COUNT(*) AS n FROM messages WHERE accountId = ?")
    .get(accountId) as unknown as { n: number };
  return row?.n ?? 0;
}

export interface SyncStateRow {
  historyId: string | null;
  fullSyncDone: boolean;
  lastSyncAt: number | null;
}

export function getSyncState(accountId: string): SyncStateRow {
  const d = getDb();
  const row = d
    .prepare("SELECT historyId, fullSyncDone, lastSyncAt FROM sync_state WHERE accountId = ?")
    .get(accountId) as unknown as
    | { historyId: string | null; fullSyncDone: number; lastSyncAt: number | null }
    | undefined;
  if (!row) return { historyId: null, fullSyncDone: false, lastSyncAt: null };
  return {
    historyId: row.historyId,
    fullSyncDone: row.fullSyncDone === 1,
    lastSyncAt: row.lastSyncAt,
  };
}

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

export function setSyncState(accountId: string, patch: Partial<SyncStateRow>): void {
  const d = getDb();
  const current = getSyncState(accountId);
  const next = {
    historyId: patch.historyId !== undefined ? patch.historyId : current.historyId,
    fullSyncDone: patch.fullSyncDone !== undefined ? patch.fullSyncDone : current.fullSyncDone,
    lastSyncAt: patch.lastSyncAt !== undefined ? patch.lastSyncAt : current.lastSyncAt,
  };
  d.prepare(`
    INSERT INTO sync_state (accountId, historyId, fullSyncDone, lastSyncAt)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(accountId) DO UPDATE SET
      historyId    = excluded.historyId,
      fullSyncDone = excluded.fullSyncDone,
      lastSyncAt   = excluded.lastSyncAt
  `).run(accountId, next.historyId, next.fullSyncDone ? 1 : 0, next.lastSyncAt);
}

export function setSyncCheckpoint(
  accountId: string,
  patch: Partial<SyncStateRow>,
  entries: Record<string, string>,
): void {
  inTransaction(() => {
    setSyncState(accountId, patch);
    for (const [key, value] of Object.entries(entries)) setKv(key, value);
  });
}
