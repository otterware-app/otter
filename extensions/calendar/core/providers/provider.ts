import type {
  RsvpResponse,
  CalendarEvent,
  RespondOptions,
  CalendarInfo,
  BusyBlock,
  EventInput,
} from "@otter/contracts/calendar";
export type * from "@otter/contracts/calendar";

export class NoCalendarAccess extends Error {}

/** A calendar's sync token the provider no longer takes: list the calendar's events again. */
export class CalendarSyncExpired extends Error {}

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
  ): Promise<{ response: RsvpResponse | "needsAction"; htmlLink: string | null } | null>;
  respond(accountId: string, uid: string, response: RsvpResponse): Promise<boolean>;
  listCalendars(accountId: string, assertActive?: () => void): Promise<CalendarInfo[]>;
  // Without a calendarId, the account's default calendar.
  listEvents(
    accountId: string,
    range: { from: string; to: string; query?: string; limit: number; calendarId?: string },
  ): Promise<CalendarEvent[]>;
  syncEvents(
    accountId: string,
    calendarId: string,
    request: { from: string; to: string; token: string | null },
    assertActive?: () => void,
  ): Promise<CalendarChanges>;
  /**
   * Asks the provider to tell the relay when the calendars change, renewing what's about to
   * lapse; answers whether it watches any (the rest are polled).
   */
  watchEvents(
    accountId: string,
    calendarIds: string[],
    target: CalendarPushTarget,
    assertActive?: () => void,
  ): Promise<boolean>;
  stopWatchingEvents(accountId: string, assertActive?: () => void): Promise<void>;
  getEvent(accountId: string, eventId: string, calendarId?: string): Promise<CalendarEvent>;
  createEvent(
    accountId: string,
    input: EventInput,
    notify: boolean,
    calendarId?: string,
  ): Promise<CalendarEvent>;
  updateEvent(
    accountId: string,
    eventId: string,
    patch: EventInput,
    notify: boolean,
    calendarId?: string,
  ): Promise<CalendarEvent>;
  deleteEvent(
    accountId: string,
    eventId: string,
    notify: boolean,
    calendarId?: string,
  ): Promise<void>;
  respondToEvent(
    accountId: string,
    eventId: string,
    response: RsvpResponse,
    calendarId?: string,
    options?: RespondOptions,
  ): Promise<CalendarEvent>;
  schedule(
    accountId: string,
    emails: string[],
    range: { from: string; to: string },
  ): Promise<Record<string, BusyBlock[] | null>>;
}
