import { recordKey } from "@otter/contracts/formats";
import { readableItems } from "@otter/shared/schema";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import { databaseOf } from "@otter/runtime/sql-client";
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

const database = databaseOf("calendar", { "001_initial": initial });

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
const readStoredEvent = S.decodeUnknownOption(S.fromJsonString(storedEvent));
const readEvents = S.decodeUnknownEffect(S.Array(S.Struct({ event: S.String })));
const readTimed = S.decodeUnknownEffect(
  S.Array(S.Struct({ startMs: S.Finite, endMs: S.Finite, event: S.String })),
);
const readIds = S.decodeUnknownEffect(S.Array(S.Struct({ id: S.String })));

const parse = (event: string) => Option.getOrNull(readStoredEvent(event));

export const putEvent = Effect.fnUntraced(function* (
  accountId: string,
  calendarId: string,
  event: CalendarEvent,
) {
  const sql = yield* database;
  const { startMs, endMs } = timesOf(event);
  const { id, seriesId } = event;
  yield* sql`INSERT OR REPLACE INTO calendar_events
    (accountId, calendarId, id, startMs, endMs, seriesId, event)
    VALUES (${accountId}, ${calendarId}, ${id}, ${startMs}, ${endMs}, ${seriesId}, ${JSON.stringify(event)})`;
});

export const deleteEvent = Effect.fnUntraced(function* (
  accountId: string,
  calendarId: string,
  id: string,
) {
  const sql = yield* database;
  yield* sql`DELETE FROM calendar_events
    WHERE accountId = ${accountId} AND calendarId = ${calendarId} AND id = ${id}`;
});

export const getEvent = Effect.fnUntraced(function* (
  accountId: string,
  calendarId: string,
  id: string,
) {
  const sql = yield* database;
  const [row] = yield* readEvents(
    yield* sql`SELECT event FROM calendar_events
      WHERE accountId = ${accountId} AND calendarId = ${calendarId} AND id = ${id}`,
  );
  return row ? parse(row.event) : null;
});

const readHolders = S.decodeUnknownEffect(S.Array(S.Struct({ calendarId: S.String })));

/** The calendar the account keeps an event in, when it does. */
export const calendarHolding = Effect.fnUntraced(function* (accountId: string, id: string) {
  const sql = yield* database;
  const [row] = yield* readHolders(
    yield* sql`SELECT calendarId FROM calendar_events
      WHERE accountId = ${accountId} AND id = ${id} LIMIT 1`,
  );
  return row?.calendarId ?? null;
});

/** Answers every event of a series kept here. */
export const answerSeries = Effect.fnUntraced(function* (
  accountId: string,
  calendarId: string,
  seriesId: string,
  response: CalendarEvent["response"],
) {
  const sql = yield* database;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const rows = yield* readEvents(
        yield* sql`SELECT event FROM calendar_events
          WHERE accountId = ${accountId} AND calendarId = ${calendarId} AND seriesId = ${seriesId}`,
      );
      for (const row of rows) {
        const event = parse(row.event);
        if (event) yield* putEvent(accountId, calendarId, { ...event, response });
      }
    }),
  );
});

/** The events in [fromMs, toMs); all-day ones as their dates fall in this time zone. */
export const eventsIn = Effect.fnUntraced(function* (
  accountId: string,
  calendarId: string,
  fromMs: number,
  toMs: number,
) {
  const sql = yield* database;
  const rows = yield* readTimed(
    yield* sql`SELECT startMs, endMs, event FROM calendar_events
      WHERE accountId = ${accountId} AND calendarId = ${calendarId}
        AND startMs < ${toMs + DAY_MS} AND endMs > ${fromMs - DAY_MS}
      ORDER BY startMs`,
  );
  const out: CalendarEvent[] = [];
  for (const row of rows) {
    const event = parse(row.event);
    if (!event) continue;
    const { startMs, endMs } = event.allDay ? timesOf(event) : row;
    if (startMs < toMs && endMs > fromMs) out.push(event);
  }
  return out;
});

/** Changes since the window's token, and the token for the next ones. */
export const applyChanges = Effect.fnUntraced(function* (
  accountId: string,
  calendarId: string,
  window: Window,
  events: CalendarEvent[],
  removed: string[],
) {
  const sql = yield* database;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      for (const event of events) yield* putEvent(accountId, calendarId, event);
      for (const id of removed) yield* deleteEvent(accountId, calendarId, id);
      yield* setWindow(accountId, calendarId, window);
    }),
  );
});

/** The window listed whole: what it held and the listing didn't name is gone. */
export const replaceWindow = Effect.fnUntraced(function* (
  accountId: string,
  calendarId: string,
  window: Window,
  events: CalendarEvent[],
) {
  const sql = yield* database;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const kept = new Set(events.map((e) => e.id));
      const held = yield* readIds(
        yield* sql`SELECT id FROM calendar_events
          WHERE accountId = ${accountId} AND calendarId = ${calendarId}
            AND startMs < ${window.toMs} AND endMs > ${window.fromMs}`,
      );
      for (const { id } of held) if (!kept.has(id)) yield* deleteEvent(accountId, calendarId, id);
      for (const event of events) yield* putEvent(accountId, calendarId, event);
      yield* setWindow(accountId, calendarId, window);
    }),
  );
});

const setWindow = Effect.fnUntraced(function* (
  accountId: string,
  calendarId: string,
  { fromMs, toMs, token }: Window,
) {
  const sql = yield* database;
  yield* sql`INSERT OR REPLACE INTO calendar_windows
    ${sql.insert({ accountId, calendarId, fromMs, toMs, token })}`;
});

const readWindows = S.decodeUnknownEffect(
  S.Array(S.Struct({ fromMs: S.Finite, toMs: S.Finite, token: S.NullOr(S.String) })),
);

export const windowOf = Effect.fnUntraced(function* (accountId: string, calendarId: string) {
  const sql = yield* database;
  const [window] = yield* readWindows(
    yield* sql`SELECT fromMs, toMs, token FROM calendar_windows
      WHERE accountId = ${accountId} AND calendarId = ${calendarId}`,
  );
  return window ?? null;
});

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
const readStoredList = S.decodeUnknownOption(S.fromJsonString(storedList));
const readLists = S.decodeUnknownEffect(S.Array(S.Struct({ list: S.String })));

export const getList = Effect.fnUntraced(function* (
  accountId: string,
): Effect.fn.Return<StoredList | null, Error> {
  const sql = yield* database;
  const [row] = yield* readLists(
    yield* sql`SELECT list FROM calendar_lists WHERE accountId = ${accountId}`,
  );
  return row ? Option.getOrNull(readStoredList(row.list)) : null;
});

/**
 * The account's calendars; the events of those it no longer lists go, unless the list is only
 * the primary one because the sign-in may not read the rest yet.
 */
export const saveList = Effect.fnUntraced(function* (accountId: string, list: StoredList) {
  const sql = yield* database;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`INSERT OR REPLACE INTO calendar_lists (accountId, list)
        VALUES (${accountId}, ${JSON.stringify(list)})`;
      if (list.needsAccess) return;
      const listed = JSON.stringify(list.calendars.map((c) => c.id));
      for (const table of ["calendar_events", "calendar_windows"])
        yield* sql`DELETE FROM ${sql(table)} WHERE accountId = ${accountId}
          AND calendarId NOT IN (SELECT value FROM json_each(${listed}))`;
    }),
  );
});

export const removeAccount = Effect.fnUntraced(function* (accountId: string) {
  const sql = yield* database;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      for (const table of ["calendar_events", "calendar_windows", "calendar_lists"])
        yield* sql`DELETE FROM ${sql(table)} WHERE accountId = ${accountId}`;
    }),
  );
});
