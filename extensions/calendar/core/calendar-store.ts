import { recordKey } from "@otter/contracts/formats";
import { readableItems } from "@otter/shared/schema";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import type { SqlDatabase } from "@otter/runtime/platform";
import { databaseFor, stmt, transaction as sqliteTransaction } from "@otter/runtime/sqlite";
import { initial } from "./migrations/001-initial.ts";
import type { CalendarEvent, CalendarInfo } from "./providers/provider.ts";

/**
 * The calendars' events, kept as their providers last said (calendar-sync.ts keeps them
 * current), so any range draws from here at once. A calendar's window is the range listed
 * from the provider, with the token for what changed since.
 */

export type StoredList = { calendars: CalendarInfo[]; needsAccess?: boolean; syncedAt: number };

export type Window = { fromMs: number; toMs: number; token: string | null };

const DAY_MS = 86_400_000;

const getDb = databaseFor("calendar", { "001_initial": initial });

function transaction(run: (d: SqlDatabase) => void): void {
  const d = getDb();
  sqliteTransaction(d, () => run(d));
}

/** All-day dates are local days, their end the day after; as the renderer reads them. */
function instant(value: string, allDay: boolean): number {
  if (allDay || /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [y, m, d] = value.slice(0, 10).split("-").map(Number);
    return new Date(y!, m! - 1, d!).getTime();
  }
  return Date.parse(value);
}

export function timesOf(event: CalendarEvent): { startMs: number; endMs: number } {
  const startMs = instant(event.start, event.allDay) || 0;
  const endMs = Math.max(
    instant(event.end, event.allDay) || 0,
    startMs + (event.allDay ? DAY_MS : 0),
  );
  return { startMs, endMs };
}

const eventFields = S.Struct({
  id: S.String,
  title: S.String,
  start: S.String,
  end: S.String,
  allDay: S.Boolean,
  attendees: S.mutable(S.Array(S.Struct({ email: S.String }))),
  reminders: S.optional(S.NullOr(S.mutable(S.Array(S.Finite)))),
});
const isEvent = S.is(eventFields);
const storedEvent = S.declare((value): value is CalendarEvent => isEvent(value));
const readStoredEvent = S.decodeUnknownOption(storedEvent);

function parse(row: Record<string, unknown>): CalendarEvent | null {
  try {
    return Option.getOrUndefined(readStoredEvent(JSON.parse(String(row.event)))) ?? null;
  } catch {
    return null;
  }
}

function put(d: SqlDatabase, accountId: string, calendarId: string, event: CalendarEvent): void {
  const { startMs, endMs } = timesOf(event);
  stmt(
    d,
    `INSERT OR REPLACE INTO calendar_events (accountId, calendarId, id, startMs, endMs, seriesId, event)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(accountId, calendarId, event.id, startMs, endMs, event.seriesId, JSON.stringify(event));
}

export function putEvent(accountId: string, calendarId: string, event: CalendarEvent): void {
  put(getDb(), accountId, calendarId, event);
}

export function deleteEvent(accountId: string, calendarId: string, id: string): void {
  getDb()
    .prepare("DELETE FROM calendar_events WHERE accountId = ? AND calendarId = ? AND id = ?")
    .run(accountId, calendarId, id);
}

export function getEvent(accountId: string, calendarId: string, id: string): CalendarEvent | null {
  const row = getDb()
    .prepare("SELECT event FROM calendar_events WHERE accountId = ? AND calendarId = ? AND id = ?")
    .get(accountId, calendarId, id);
  return row ? parse(row) : null;
}

/** The calendar the account keeps an event in, when it does. */
export function calendarHolding(accountId: string, id: string): string | null {
  const row = getDb()
    .prepare("SELECT calendarId FROM calendar_events WHERE accountId = ? AND id = ? LIMIT 1")
    .get(accountId, id);
  return row ? String(row.calendarId) : null;
}

export function seriesEvents(
  accountId: string,
  calendarId: string,
  seriesId: string,
): CalendarEvent[] {
  return getDb()
    .prepare(
      "SELECT event FROM calendar_events WHERE accountId = ? AND calendarId = ? AND seriesId = ?",
    )
    .all(accountId, calendarId, seriesId)
    .map(parse)
    .filter((event) => event !== null);
}

/** The events in [fromMs, toMs); all-day ones as their dates fall in this time zone. */
export function eventsIn(
  accountId: string,
  calendarId: string,
  fromMs: number,
  toMs: number,
): CalendarEvent[] {
  const rows = stmt(
    getDb(),
    `SELECT startMs, endMs, event FROM calendar_events
     WHERE accountId = ? AND calendarId = ? AND startMs < ? AND endMs > ?
     ORDER BY startMs`,
  ).all(accountId, calendarId, toMs + DAY_MS, fromMs - DAY_MS) as unknown as {
    startMs: number;
    endMs: number;
    event: string;
  }[];
  const out: CalendarEvent[] = [];
  for (const row of rows) {
    const event = parse(row);
    if (!event) continue;
    if (event.allDay) {
      const { startMs, endMs } = timesOf(event);
      if (startMs < toMs && endMs > fromMs) out.push(event);
    } else if (row.startMs < toMs && row.endMs > fromMs) {
      out.push(event);
    }
  }
  return out;
}

/** Changes since the window's token, and the token for the next ones. */
export function applyChanges(
  accountId: string,
  calendarId: string,
  window: Window,
  events: CalendarEvent[],
  removed: string[],
): void {
  transaction((d) => {
    for (const event of events) put(d, accountId, calendarId, event);
    const remove = d.prepare(
      "DELETE FROM calendar_events WHERE accountId = ? AND calendarId = ? AND id = ?",
    );
    for (const id of removed) remove.run(accountId, calendarId, id);
    setWindow(d, accountId, calendarId, window);
  });
}

/** The window listed whole: what it held and the listing didn't name is gone. */
export function replaceWindow(
  accountId: string,
  calendarId: string,
  window: Window,
  events: CalendarEvent[],
): void {
  transaction((d) => {
    const kept = new Set(events.map((e) => e.id));
    const stale = d
      .prepare(
        `SELECT id FROM calendar_events
         WHERE accountId = ? AND calendarId = ? AND startMs < ? AND endMs > ?`,
      )
      .all(accountId, calendarId, window.toMs, window.fromMs)
      .map((row) => String(row.id))
      .filter((id) => !kept.has(id));
    const remove = d.prepare(
      "DELETE FROM calendar_events WHERE accountId = ? AND calendarId = ? AND id = ?",
    );
    for (const id of stale) remove.run(accountId, calendarId, id);
    for (const event of events) put(d, accountId, calendarId, event);
    setWindow(d, accountId, calendarId, window);
  });
}

function setWindow(d: SqlDatabase, accountId: string, calendarId: string, window: Window) {
  d.prepare(
    `INSERT OR REPLACE INTO calendar_windows (accountId, calendarId, fromMs, toMs, token)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(accountId, calendarId, window.fromMs, window.toMs, window.token);
}

export function windowOf(accountId: string, calendarId: string): Window | null {
  const row = getDb()
    .prepare(
      "SELECT fromMs, toMs, token FROM calendar_windows WHERE accountId = ? AND calendarId = ?",
    )
    .get(accountId, calendarId);
  return row
    ? {
        fromMs: Number(row.fromMs),
        toMs: Number(row.toMs),
        token: row.token === null ? null : String(row.token),
      }
    : null;
}

const calendarFields = S.Struct({
  id: S.String,
  name: S.String,
  reminders: S.optional(S.NullOr(S.mutable(S.Array(S.Finite)))),
});
const isCalendar = S.is(calendarFields);
const storedCalendar = S.declare((value): value is CalendarInfo => isCalendar(value));
const storedList = S.StructWithRest(
  S.Struct({
    calendars: readableItems(storedCalendar),
    needsAccess: S.optional(S.Boolean),
    syncedAt: S.Finite,
  }),
  [S.Record(recordKey, S.Unknown)],
);
const readStoredList = S.decodeUnknownSync(storedList);

export function getList(accountId: string): StoredList | null {
  const row = getDb().prepare("SELECT list FROM calendar_lists WHERE accountId = ?").get(accountId);
  if (!row) return null;
  try {
    return readStoredList(JSON.parse(String(row.list)));
  } catch {
    return null;
  }
}

/**
 * The account's calendars; the events of those it no longer lists go, unless the list is only
 * the primary one because the sign-in may not read the rest yet.
 */
export function saveList(accountId: string, list: StoredList): void {
  transaction((d) => {
    d.prepare("INSERT OR REPLACE INTO calendar_lists (accountId, list) VALUES (?, ?)").run(
      accountId,
      JSON.stringify(list),
    );
    if (list.needsAccess) return;
    const ids = list.calendars.map((c) => c.id);
    const marks = ids.map(() => "?").join(", ") || "''";
    for (const table of ["calendar_events", "calendar_windows"])
      d.prepare(`DELETE FROM ${table} WHERE accountId = ? AND calendarId NOT IN (${marks})`).run(
        accountId,
        ...ids,
      );
  });
}

export function removeAccount(accountId: string): void {
  transaction((d) => {
    for (const table of ["calendar_events", "calendar_windows", "calendar_lists"])
      d.prepare(`DELETE FROM ${table} WHERE accountId = ?`).run(accountId);
  });
}
