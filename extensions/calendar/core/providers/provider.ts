import {
  NoCalendarAccess,
  CalendarWriteUncertain,
  OperationFailed,
  type ProviderFailure,
} from "@otter/contracts/failures";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as S from "effect/Schema";
import type { SqlError } from "effect/sql/SqlError";
import { isSyncCancelled, type SyncCancelled } from "@otter/runtime/connections/requests";
import type { Superseded } from "../session.ts";
import type {
  RsvpResponse,
  CalendarEvent,
  RespondOptions,
  CalendarInfo,
  BusyBlock,
  EventInput,
} from "@otter/contracts/calendar";
export type * from "@otter/contracts/calendar";

export { NoCalendarAccess, CalendarWriteUncertain };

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

export type CalendarFailure =
  | NoCalendarAccess
  | ProviderFailure
  | CalendarWriteUncertain
  | OperationFailed
  | SyncCancelled
  | Superseded;
export type CalendarStorageFailure = SqlError | S.SchemaError;
export type CalendarSyncFailure = CalendarFailure | CalendarSyncExpired | CalendarStorageFailure;

export const isCalendarCancellation = (error: unknown): error is SyncCancelled | Superseded =>
  isSyncCancelled(error) || Predicate.isTagged(error, "Superseded");

export const calendarValue = <A>(read: () => A) =>
  Effect.try({
    try: read,
    catch: (cause) => {
      if (isCalendarCancellation(cause) || S.is(OperationFailed)(cause)) return cause;
      if (cause instanceof RangeError || cause instanceof SyntaxError)
        return new OperationFailed({ message: cause.message });
      throw cause;
    },
  });

export interface CalendarProvider {
  findEvent(
    accountId: string,
    uid: string,
  ): Effect.Effect<
    { response: RsvpResponse | "needsAction"; htmlLink: string | null } | null,
    CalendarFailure
  >;
  respond(
    accountId: string,
    uid: string,
    response: RsvpResponse,
  ): Effect.Effect<boolean, CalendarFailure>;
  listCalendars(
    accountId: string,
    assertActive?: () => void,
  ): Effect.Effect<CalendarInfo[], CalendarFailure>;
  // Without a calendarId, the account's default calendar.
  listEvents(
    accountId: string,
    range: { from: string; to: string; query?: string; limit: number; calendarId?: string },
  ): Effect.Effect<CalendarEvent[], CalendarFailure>;
  syncEvents(
    accountId: string,
    calendarId: string,
    request: { from: string; to: string; token: string | null },
    assertActive?: () => void,
  ): Effect.Effect<CalendarChanges, CalendarFailure | CalendarSyncExpired>;
  /**
   * Asks the provider to tell the relay when the calendars change, renewing what's about to
   * lapse; answers whether it watches any (the rest are polled).
   */
  watchEvents(
    accountId: string,
    calendarIds: string[],
    target: CalendarPushTarget,
    assertActive?: () => void,
  ): Effect.Effect<boolean, CalendarFailure | CalendarStorageFailure>;
  stopWatchingEvents(
    accountId: string,
    assertActive?: () => void,
  ): Effect.Effect<void, CalendarFailure | CalendarStorageFailure>;
  getEvent(
    accountId: string,
    eventId: string,
    calendarId?: string,
  ): Effect.Effect<CalendarEvent, CalendarFailure>;
  createEvent(
    accountId: string,
    input: EventInput,
    notify: boolean,
    calendarId?: string,
  ): Effect.Effect<CalendarEvent, CalendarFailure>;
  updateEvent(
    accountId: string,
    eventId: string,
    patch: EventInput,
    notify: boolean,
    calendarId?: string,
  ): Effect.Effect<CalendarEvent, CalendarFailure>;
  deleteEvent(
    accountId: string,
    eventId: string,
    notify: boolean,
    calendarId?: string,
  ): Effect.Effect<void, CalendarFailure>;
  respondToEvent(
    accountId: string,
    eventId: string,
    response: RsvpResponse,
    calendarId?: string,
    options?: RespondOptions,
  ): Effect.Effect<CalendarEvent, CalendarFailure>;
  schedule(
    accountId: string,
    emails: string[],
    range: { from: string; to: string },
  ): Effect.Effect<Record<string, BusyBlock[] | null>, CalendarFailure>;
}
