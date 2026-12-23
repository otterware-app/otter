import * as Effect from "effect/Effect";
import type { CalendarOperations, TeammateSchedule } from "@otter/contracts/calendar";
import type { Operations } from "@otter/runtime/effects";
import { calendarProvider } from "./providers/index.ts";
import { calendarValue } from "./providers/provider.ts";
import { OperationFailed } from "@otter/contracts/failures";
import { accountCalendars, syncDueCalendars } from "./calendar-sync.ts";
import { calendarSession } from "./session.ts";
import { calendarOf, eventsInRange } from "./windows.ts";
import { events } from "./events.ts";

const domainOf = (email: string) => email.slice(email.lastIndexOf("@") + 1).toLowerCase();

function batchesOf(accountIds: string[], emails: string[]): [string, string[]][] {
  const usable = accountIds.filter((id) => calendarProvider(id));
  if (!usable.length) return [];
  const groups = new Map<string, string[]>();
  for (const email of emails) {
    const via = usable.find((id) => domainOf(id) === domainOf(email)) ?? usable[0]!;
    groups.set(via, [...(groups.get(via) ?? []), email]);
  }
  // Graph's getSchedule takes at most 20 people a request (Google's freeBusy, 50).
  return [...groups].flatMap(([accountId, group]) =>
    Array.from({ length: Math.ceil(group.length / 20) }, (_, i): [string, string[]] => [
      accountId,
      group.slice(i * 20, i * 20 + 20),
    ]),
  );
}

const strings = (value: unknown) =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

function checkedCalendar<T extends { calendarId?: string }, A, E>(
  work: (p: T) => Effect.Effect<A, E>,
) {
  return (params: T & { calendarId: string }) => {
    if (typeof params?.calendarId !== "string" || !params.calendarId.trim())
      return Effect.fail(new OperationFailed({ message: "calendarId is required." }));
    return work(params);
  };
}

export const calendar = {
  schedule: (params) =>
    Effect.gen(function* () {
      const { from, to } = params ?? {};
      if (!from || !to)
        return yield* Effect.fail(new OperationFailed({ message: "from and to are required." }));
      const batches = batchesOf(strings(params.accountIds), strings(params.emails)).map(
        ([accountId, group]) => ({ session: calendarSession(accountId), group }),
      );
      const answers = yield* Effect.forEach(
        batches,
        ({ session, group }) => {
          const { accountId } = session;
          return Effect.gen(function* () {
            yield* calendarValue(session.assertActive);
            const provider = yield* calendarValue(() => calendarOf(accountId));
            const found = yield* provider.schedule(accountId, group, { from, to });
            yield* calendarValue(session.assertActive);
            return found;
          }).pipe(
            Effect.match({
              onSuccess: (found): TeammateSchedule[] =>
                group.map((email) => ({ email, accountId, blocks: found[email] ?? null })),
              onFailure: (failure): TeammateSchedule[] =>
                group.map((email) => ({
                  email,
                  accountId,
                  blocks: null,
                  error: failure._tag === "NoCalendarAccess" ? "noAccess" : "failed",
                })),
            }),
          );
        },
        { concurrency: 4 },
      );
      return answers.flat();
    }),

  listCalendars: (params) =>
    Effect.forEach(
      strings(params?.accountIds)
        .filter((id) => calendarProvider(id))
        .map(calendarSession),
      accountCalendars,
      {
        concurrency: 4,
      },
    ),

  listEvents: (params) =>
    Effect.suspend(() => {
      const { from, to, calendars } = params ?? {};
      if (!from || !to)
        return Effect.fail(new OperationFailed({ message: "from and to are required." }));
      const refs = Array.isArray(calendars)
        ? calendars.filter(
            (c) =>
              typeof c?.accountId === "string" &&
              c.accountId &&
              calendarProvider(c.accountId) &&
              typeof c.calendarId === "string" &&
              c.calendarId,
          )
        : [];
      return eventsInRange(refs, from, to);
    }),

  sync: () => syncDueCalendars("asked"),
  createEvent: checkedCalendar(events.create),
  updateEvent: checkedCalendar(events.update),
  deleteEvent: checkedCalendar(events.remove),
  respondToEvent: checkedCalendar(events.respond),
} satisfies Operations<CalendarOperations>;
