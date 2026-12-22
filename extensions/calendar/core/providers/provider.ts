import * as Data from "effect/Data";
import type * as Effect from "effect/Effect";
import type {
  RsvpResponse,
  CalendarEvent,
  RespondOptions,
  CalendarInfo,
  BusyBlock,
  EventInput,
} from "@otter/contracts/calendar";
export type * from "@otter/contracts/calendar";

export class NoCalendarAccess extends Data.TaggedError("NoCalendarAccess")<{ message: string }> {
  constructor(message = "") {
    super({ message });
  }
}

/** A calendar's sync token the provider no longer takes: list the calendar's events again. */
export class CalendarSyncExpired extends Data.TaggedError("CalendarSyncExpired")<{
  message: string;
}> {
  constructor(message = "") {
    super({ message });
  }
}

/**
 * What `syncEvents` found: without a token, every event of the range; with one, what changed
 * since (anywhere in the calendar for Google, in the token's range for Outlook). `token` asks
 * for the next changes; null when the provider gave none.
 */
export type CalendarChanges = { events: CalendarEvent[]; removed: string[]; token: string | null };

/** Where the relay takes a calendar's change notifications, and the secret they carry. */
export type CalendarPushTarget = { notificationUrl: string; token: string };

export interface CalendarProvider {
  findEvent(
    accountId: string,
    uid: string,
  ): Effect.Effect<
    { response: RsvpResponse | "needsAction"; htmlLink: string | null } | null,
    Error | NoCalendarAccess
  >;
  respond(
    accountId: string,
    uid: string,
    response: RsvpResponse,
  ): Effect.Effect<boolean, Error | NoCalendarAccess>;
  listCalendars(
    accountId: string,
    assertActive?: () => void,
  ): Effect.Effect<CalendarInfo[], Error | NoCalendarAccess>;
  // Without a calendarId, the account's default calendar.
  listEvents(
    accountId: string,
    range: { from: string; to: string; query?: string; limit: number; calendarId?: string },
  ): Effect.Effect<CalendarEvent[], Error | NoCalendarAccess>;
  syncEvents(
    accountId: string,
    calendarId: string,
    request: { from: string; to: string; token: string | null },
    assertActive?: () => void,
  ): Effect.Effect<CalendarChanges, Error | NoCalendarAccess | CalendarSyncExpired>;
  /**
   * Asks the provider to tell the relay when the calendars change, renewing what's about to
   * lapse; answers whether it watches any (the rest are polled).
   */
  watchEvents(
    accountId: string,
    calendarIds: string[],
    target: CalendarPushTarget,
    assertActive?: () => void,
  ): Effect.Effect<boolean, Error | NoCalendarAccess>;
  stopWatchingEvents(
    accountId: string,
    assertActive?: () => void,
  ): Effect.Effect<void, Error | NoCalendarAccess>;
  getEvent(
    accountId: string,
    eventId: string,
    calendarId?: string,
  ): Effect.Effect<CalendarEvent, Error | NoCalendarAccess>;
  createEvent(
    accountId: string,
    input: EventInput,
    notify: boolean,
    calendarId?: string,
  ): Effect.Effect<CalendarEvent, Error | NoCalendarAccess>;
  updateEvent(
    accountId: string,
    eventId: string,
    patch: EventInput,
    notify: boolean,
    calendarId?: string,
  ): Effect.Effect<CalendarEvent, Error | NoCalendarAccess>;
  deleteEvent(
    accountId: string,
    eventId: string,
    notify: boolean,
    calendarId?: string,
  ): Effect.Effect<void, Error | NoCalendarAccess>;
  respondToEvent(
    accountId: string,
    eventId: string,
    response: RsvpResponse,
    calendarId?: string,
    options?: RespondOptions,
  ): Effect.Effect<CalendarEvent, Error | NoCalendarAccess>;
  schedule(
    accountId: string,
    emails: string[],
    range: { from: string; to: string },
  ): Effect.Effect<Record<string, BusyBlock[] | null>, Error | NoCalendarAccess>;
}
