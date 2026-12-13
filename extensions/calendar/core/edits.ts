import type { CalendarEvent, EventInput } from "@otter/contracts/calendar";
import * as Effect from "effect/Effect";
import { providerKindOf } from "@otter/runtime/connections/account-store";
import { attempt } from "@otter/runtime/effects";
import * as store from "./calendar-store.ts";
import { calendarOf } from "./windows.ts";
import { syncAccountSoon } from "./calendar-sync.ts";
import { calendarSession, calendarState, changed, type CalendarSession } from "./session.ts";

async function editing<T>(
  session: CalendarSession,
  calendarId: string,
  work: () => Promise<T>,
): Promise<T> {
  session.assertActive();
  calendarOf(session.accountId);
  const state = calendarState(session, calendarId);
  state.editing++;
  state.revision++;
  try {
    return await work();
  } finally {
    state.editing--;
    state.revision++;
    changed(session);
    syncAccountSoon(session);
  }
}

export function changeEvent<A extends CalendarEvent | void>(
  target: { accountId: string; eventId: string; calendarId?: string },
  preview: (before: CalendarEvent) => CalendarEvent | null,
  write: () => Promise<A>,
  committed?: (before: CalendarEvent | null) => void,
) {
  const { accountId, eventId } = target;
  if (!eventId) return Effect.fail(new Error("eventId is required."));
  const session = calendarSession(accountId);
  // Agents may know only the event id. Gmail defaults to primary, Graph uses the
  // calendar that holds the event, if it's already in the local store.
  const calendarId =
    target.calendarId ??
    (providerKindOf(accountId) === "gmail" ? "primary" : store.calendarHolding(accountId, eventId));

  const save = attempt(async () => {
    session.assertActive();
    if (!calendarId) {
      try {
        return await write();
      } finally {
        syncAccountSoon(session);
      }
    }
    return editing(session, calendarId, async () => {
      const before = store.getEvent(accountId, calendarId, eventId);
      if (before) {
        const next = preview(before);
        if (next) store.putEvent(accountId, calendarId, next);
        else store.deleteEvent(accountId, calendarId, eventId);
        changed(session);
      }
      let done: A;
      try {
        done = await write();
      } catch (error) {
        if (before && session.current()) store.putEvent(accountId, calendarId, before);
        throw error;
      }
      if (session.current()) {
        if (done) store.putEvent(accountId, calendarId, done);
        committed?.(before);
      }
      return done;
    });
  });
  return calendarState(session, calendarId ?? "").writes(eventId, Effect.uninterruptible(save));
}

export function createEvent(
  accountId: string,
  calendarId: string,
  write: () => Promise<CalendarEvent>,
) {
  const session = calendarSession(accountId);
  return attempt(async () => {
    const made = await editing(session, calendarId, async () => {
      const event = await write();
      if (session.current() && event.seriesId !== event.id)
        store.putEvent(accountId, calendarId, event);
      return event;
    });
    if (made.seriesId === made.id) syncAccountSoon(session, 0);
    return made;
  });
}

export function answeredSeries(
  accountId: string,
  calendarId: string,
  seriesId: string,
  response: CalendarEvent["response"],
): void {
  for (const event of store.seriesEvents(accountId, calendarId, seriesId))
    store.putEvent(accountId, calendarId, { ...event, response });
}

/** An event as a patch leaves it, until the provider says. */
export function patched(event: CalendarEvent, patch: EventInput): CalendarEvent {
  const next = { ...event };
  if (patch.title !== undefined) next.title = patch.title;
  if (patch.allDay !== undefined) next.allDay = patch.allDay;
  if (patch.start !== undefined) {
    next.start = patch.start;
    if (patch.end === undefined && !next.allDay) {
      const length = Date.parse(event.end) - Date.parse(event.start);
      if (length > 0) next.end = new Date(Date.parse(patch.start) + length).toISOString();
    }
  }
  if (patch.end !== undefined) next.end = patch.end;
  if (patch.location !== undefined) next.location = patch.location || null;
  if (patch.description !== undefined) next.description = patch.description || null;
  if (patch.attendees !== undefined)
    next.attendees = patch.attendees.map(
      (email) =>
        event.attendees.find((a) => a.email.toLowerCase() === email.toLowerCase()) ?? {
          email,
          response: "needsAction" as const,
        },
    );
  if (patch.videoCall === false) next.meetingLink = null;
  if (patch.reminders !== undefined) next.reminders = patch.reminders;
  return next;
}
