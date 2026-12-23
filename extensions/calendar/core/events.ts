import type {
  CalendarOperations,
  EventInput,
  RespondOptions,
  RsvpResponse,
} from "@otter/contracts/calendar";
import * as Effect from "effect/Effect";
import { OperationFailed } from "@otter/contracts/failures";
import { calendarValue, type CalendarFailure } from "./providers/provider.ts";
import { answerSeries } from "./calendar-store.ts";
import { changeEvent, createEvent, patched } from "./edits.ts";
import { calendarSession } from "./session.ts";
import { calendarOf } from "./windows.ts";

type Target = { accountId: string; eventId: string; calendarId?: string };

const MAX_REMINDER_MINUTES = 40_320;
const REPEATS = new Set(["daily", "weekdays", "weekly", "monthly", "yearly"]);

function eventInput(value: EventInput): EventInput {
  const input = { ...value };
  if (input.repeat !== undefined && !REPEATS.has(input.repeat)) delete input.repeat;
  if (input.reminders !== undefined) {
    const minutes = input.reminders;
    if (
      !Array.isArray(minutes) ||
      !minutes.every((m) => Number.isInteger(m) && m >= 0 && m <= MAX_REMINDER_MINUTES)
    )
      throw new OperationFailed({
        message: "reminders must be minutes before the start, up to four weeks.",
      });
    input.reminders = [...new Set(minutes)].sort((a, b) => a - b);
  }
  return Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
}

function readCalendar<A>(
  accountId: string,
  read: (provider: ReturnType<typeof calendarOf>) => Effect.Effect<A, CalendarFailure>,
) {
  return Effect.gen(function* () {
    const provider = yield* calendarValue(() => calendarOf(accountId));
    const owner = calendarSession(accountId);
    const result = yield* read(provider);
    yield* calendarValue(owner.assertActive);
    return result;
  });
}

export const events = {
  get: ({ accountId, eventId, calendarId }: Target) =>
    readCalendar(accountId, (provider) => provider.getEvent(accountId, eventId, calendarId)),

  search: (accountId: string, range: { from: string; to: string; query: string; limit: number }) =>
    readCalendar(accountId, (provider) => provider.listEvents(accountId, range)),

  create: ({
    accountId,
    calendarId,
    input,
    notify,
  }: Parameters<CalendarOperations["createEvent"]>[0]) =>
    Effect.gen(function* () {
      const prepared = yield* calendarValue(() => eventInput(input));
      return yield* createEvent(accountId, calendarId, () =>
        calendarOf(accountId).createEvent(accountId, prepared, notify === true, calendarId),
      );
    }),

  update: (params: Target & { patch: EventInput; notify?: boolean }) =>
    Effect.gen(function* () {
      const { accountId, eventId, calendarId, notify } = params;
      const patch = yield* calendarValue(() => eventInput(params.patch));
      return yield* changeEvent(
        params,
        (before) => patched(before, patch),
        () =>
          calendarOf(accountId).updateEvent(accountId, eventId, patch, notify === true, calendarId),
      );
    }),

  remove: (params: Target & { notify?: boolean }) =>
    Effect.gen(function* () {
      const { accountId, eventId, calendarId, notify } = params;
      return yield* changeEvent(
        params,
        () => null,
        () => calendarOf(accountId).deleteEvent(accountId, eventId, notify === true, calendarId),
      );
    }),

  respond: (params: Target & RespondOptions & { response: RsvpResponse }) =>
    Effect.gen(function* () {
      const { accountId, eventId, calendarId, response } = params;
      if (!["accepted", "declined", "tentative"].includes(response))
        return yield* Effect.fail(
          new OperationFailed({ message: "A valid response is required." }),
        );
      const allEvents = params.allEvents === true;
      const comment =
        typeof params.comment === "string" ? params.comment.trim() || undefined : undefined;
      return yield* changeEvent(
        params,
        (before) => ({ ...before, response }),
        () =>
          calendarOf(accountId).respondToEvent(accountId, eventId, response, calendarId, {
            allEvents,
            comment,
          }),
        (before) =>
          allEvents && before?.seriesId && calendarId
            ? answerSeries(accountId, calendarId, before.seriesId, response)
            : Effect.void,
      );
    }),
};

export { NoCalendarAccess } from "./providers/provider.ts";
