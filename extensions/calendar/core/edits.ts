import type { CalendarEvent, EventInput } from "@otter/contracts/calendar";
import * as Effect from "effect/Effect";
import { undisturbed } from "@otter/runtime/sql-client";
import { providerKindOf } from "@otter/runtime/connections/account-store";
import { OperationFailed } from "@otter/contracts/failures";
import {
  calendarValue,
  type CalendarFailure,
  type CalendarStorageFailure,
} from "./providers/provider.ts";
import * as store from "./calendar-store.ts";
import { calendarOf } from "./windows.ts";
import { syncAccountSoon } from "./calendar-sync.ts";
import { calendarSession, calendarState, changed, type CalendarSession } from "./session.ts";

const editing = Effect.fnUntraced(function* <A, E>(
  session: CalendarSession,
  calendarId: string,
  work: Effect.Effect<A, E>,
) {
  yield* calendarValue(session.assertActive);
  yield* calendarValue(() => calendarOf(session.accountId));
  const state = calendarState(session, calendarId);
  state.editing++;
  state.revision++;
  return yield* work.pipe(
    Effect.ensuring(
      Effect.gen(function* () {
        state.editing--;
        state.revision++;
        changed(session);
        yield* syncAccountSoon(session);
      }),
    ),
  );
});
export const changeEvent = Effect.fnUntraced(function* <A extends CalendarEvent | void>(
  target: { accountId: string; eventId: string; calendarId?: string },
  preview: (before: CalendarEvent) => CalendarEvent | null,
  write: () => Effect.Effect<A, CalendarFailure>,
  committed?: (before: CalendarEvent | null) => Effect.Effect<void, CalendarStorageFailure>,
) {
  const { accountId, eventId } = target;
  if (!eventId) return yield* Effect.fail(new OperationFailed({ message: "eventId is required." }));
  const session = calendarSession(accountId);
  const calendarId =
    target.calendarId ??
    (providerKindOf(accountId) === "gmail"
      ? "primary"
      : yield* store.calendarHolding(accountId, eventId));

  const whileCurrent = (work: Effect.Effect<void, CalendarStorageFailure>) =>
    undisturbed(Effect.suspend(() => (session.current() ? work : Effect.void)));
  const save = Effect.gen(function* () {
    yield* calendarValue(session.assertActive);
    if (!calendarId) {
      return yield* calendarValue(write).pipe(
        Effect.flatten,
        Effect.ensuring(syncAccountSoon(session)),
      );
    }
    return yield* editing(
      session,
      calendarId,
      Effect.gen(function* () {
        const before = yield* undisturbed(
          Effect.gen(function* () {
            yield* calendarValue(session.assertActive);
            const before = yield* store.getEvent(accountId, calendarId, eventId);
            if (!before) return null;
            const next = yield* calendarValue(() => preview(before));
            yield* next
              ? store.putEvent(accountId, calendarId, next)
              : store.deleteEvent(accountId, calendarId, eventId);
            return before;
          }),
        );
        if (before) changed(session);
        const done = yield* calendarValue(write).pipe(
          Effect.flatten,
          Effect.tapError(() =>
            whileCurrent(before ? store.putEvent(accountId, calendarId, before) : Effect.void),
          ),
        );
        yield* whileCurrent(
          Effect.gen(function* () {
            if (done) yield* store.putEvent(accountId, calendarId, done);
            if (committed) yield* committed(before);
          }),
        );
        return done;
      }),
    );
  });
  return yield* calendarState(session, calendarId ?? "").writes(
    eventId,
    Effect.uninterruptible(save),
  );
});

export function createEvent(
  accountId: string,
  calendarId: string,
  write: () => Effect.Effect<CalendarEvent, CalendarFailure>,
) {
  const session = calendarSession(accountId);
  return Effect.gen(function* () {
    const made = yield* editing(
      session,
      calendarId,
      Effect.gen(function* () {
        const event = yield* calendarValue(write).pipe(Effect.flatten);
        yield* undisturbed(
          Effect.suspend(() =>
            session.current() && event.seriesId !== event.id
              ? store.putEvent(accountId, calendarId, event)
              : Effect.void,
          ),
        );
        return event;
      }),
    );
    if (made.seriesId === made.id) yield* syncAccountSoon(session, 0);
    return made;
  }).pipe(Effect.uninterruptible);
}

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
