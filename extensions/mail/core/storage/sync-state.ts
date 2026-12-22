import { undisturbed } from "@otter/runtime/sql-client";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { setKv } from "@otter/runtime/connections/state";
import { getDb, updatingThreads } from "./database.ts";
import { readIds, readCount, labelsJson } from "./rows.ts";

const readMessageLabels = S.decodeUnknownEffect(
  S.Array(S.Struct({ id: S.String, labelIds: labelsJson })),
);
const readDates = S.decodeUnknownEffect(S.Array(S.Struct({ id: S.String, date: S.Number })));
const readSyncState = S.decodeUnknownEffect(
  S.Array(
    S.Struct({
      historyId: S.NullOr(S.String),
      fullSyncDone: S.Number,
      lastSyncAt: S.NullOr(S.Number),
    }),
  ),
);

export const filterUnknownIds = Effect.fnUntraced(function* (accountId: string, ids: string[]) {
  const sql = yield* getDb;
  if (ids.length === 0) return [];

  const known = new Set<string>();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const rows = yield* readIds(
      yield* sql`SELECT id FROM messages WHERE accountId = ${accountId} AND ${sql.in("id", chunk)}`,
    );
    for (const r of rows) known.add(r.id);
  }
  return ids.filter((id) => !known.has(id));
});

export const getAllMessageLabels = Effect.fnUntraced(function* (accountId: string) {
  const sql = yield* getDb;
  const rows = yield* readMessageLabels(
    yield* sql`SELECT id, labelIds FROM messages WHERE accountId = ${accountId}`,
  );
  return new Map(rows.map((r) => [r.id, r.labelIds]));
});

export const getMessageDates = Effect.fnUntraced(function* (accountId: string, ids: string[]) {
  const sql = yield* getDb;
  if (ids.length === 0) return [];

  const out: { id: string; date: number }[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    out.push(
      ...(yield* readDates(
        yield* sql`SELECT id, date FROM messages WHERE accountId = ${accountId} AND ${sql.in("id", chunk)}`,
      )),
    );
  }
  return out;
});

export const countAllMessages = Effect.fnUntraced(function* (accountId: string) {
  const sql = yield* getDb;

  const [row] = yield* readCount(
    yield* sql`SELECT COUNT(*) AS n FROM messages WHERE accountId = ${accountId}`,
  );
  return row?.n ?? 0;
});

export interface SyncStateRow {
  historyId: string | null;
  fullSyncDone: boolean;
  lastSyncAt: number | null;
}

export const getSyncState = Effect.fnUntraced(function* (accountId: string) {
  const sql = yield* getDb;

  const [row] = yield* readSyncState(
    yield* sql`SELECT historyId, fullSyncDone, lastSyncAt FROM sync_state WHERE accountId = ${accountId}`,
  );
  if (!row) return { historyId: null, fullSyncDone: false, lastSyncAt: null };
  return {
    historyId: row.historyId,
    fullSyncDone: row.fullSyncDone === 1,
    lastSyncAt: row.lastSyncAt,
  };
});

export const setSyncState = Effect.fnUntraced(function* (
  accountId: string,
  patch: Partial<SyncStateRow>,
) {
  const sql = yield* getDb;

  const current = yield* getSyncState(accountId);
  const next = {
    historyId: patch.historyId !== undefined ? patch.historyId : current.historyId,
    fullSyncDone: patch.fullSyncDone !== undefined ? patch.fullSyncDone : current.fullSyncDone,
    lastSyncAt: patch.lastSyncAt !== undefined ? patch.lastSyncAt : current.lastSyncAt,
  };
  yield* sql`
    INSERT INTO sync_state (accountId, historyId, fullSyncDone, lastSyncAt)
    VALUES (${accountId}, ${next.historyId}, ${next.fullSyncDone ? 1 : 0}, ${next.lastSyncAt})
    ON CONFLICT(accountId) DO UPDATE SET
      historyId    = excluded.historyId,
      fullSyncDone = excluded.fullSyncDone,
      lastSyncAt   = excluded.lastSyncAt
  `;
}, undisturbed);

export const setSyncCheckpoint = Effect.fnUntraced(function* (
  accountId: string,
  patch: Partial<SyncStateRow>,
  entries: Record<string, string>,
) {
  yield* setSyncState(accountId, patch);
  for (const [key, value] of Object.entries(entries)) yield* setKv(key, value);
}, updatingThreads);
