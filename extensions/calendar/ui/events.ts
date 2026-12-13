import type { CalendarEvent, EventInput } from "@otter/contracts/calendar";
import { addDays, dayKey } from "./dates";

export type CalendarRef = { accountId: string; calendarId: string };

export const calendarKey = (ref: CalendarRef) => `${ref.accountId}|${ref.calendarId}`;

/** A person's busy blocks, as one calendar, whatever case their address was typed in. */
export const personKey = (email: string) =>
  calendarKey({ accountId: `person:${email.toLowerCase()}`, calendarId: "busy" });

export type CalEvent = CalendarEvent & {
  accountId: string;
  calendarId: string;
  startMs: number;
  endMs: number;
  readOnly?: boolean;
  teammate?: string;
};

export type EventRef = Pick<CalEvent, "accountId" | "calendarId" | "id">;
export const eventKey = (event: EventRef) => calendarKey(event) + "|" + event.id;
export const sameEvent = (a: EventRef, b: EventRef) =>
  a.accountId === b.accountId && a.calendarId === b.calendarId && a.id === b.id;

export const isOrganizer = (event: CalEvent) =>
  !event.organizer || event.organizer.toLowerCase() === event.accountId.toLowerCase();

export const hasGuests = (event: CalEvent) =>
  event.attendees.some((a) => a.email.toLowerCase() !== event.accountId.toLowerCase());

/** All-day dates are local days; their end is the day after. */
function instant(value: string, allDay: boolean): number {
  if (allDay || /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [y, m, d] = value.slice(0, 10).split("-").map(Number);
    return new Date(y, m - 1, d).getTime();
  }
  return Date.parse(value);
}

export function withTimes(accountId: string, calendarId: string, event: CalendarEvent): CalEvent {
  const startMs = instant(event.start, event.allDay);
  const endMs = Math.max(
    instant(event.end, event.allDay),
    event.allDay ? addDays(new Date(startMs), 1).getTime() : startMs,
  );
  return { ...event, accountId, calendarId, startMs, endMs };
}

/** Times as the provider takes them: an instant, or a local day for all-day events. */
export function eventTimes(startMs: number, endMs: number, allDay: boolean): EventInput {
  if (!allDay)
    return { start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString() };
  return {
    start: dayKey(new Date(startMs)),
    end: dayKey(new Date(Math.max(endMs, addDays(new Date(startMs), 1).getTime()))),
    allDay,
  };
}

/** A loaded event may outlive access to its calendar. Recheck even for the agenda drawer. */
export function currentEvent(event: CalEvent | null, writable: ReadonlyMap<string, boolean>) {
  if (!event) return null;
  const access = writable.get(calendarKey(event));
  if (access === undefined) return null;
  return access ? event : { ...event, readOnly: true };
}
