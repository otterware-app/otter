import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import type { CalendarEvent, EventInput, RsvpResponse } from "@otter/contracts/calendar";
import { NoCalendarAccess, events } from "./events.ts";
import { calendar } from "./operations.ts";
import type { MailAccount } from "@otter/contracts/mail-model";
import { turnedOffCalendars } from "./calendar-sync.ts";
import {
  listMailboxes,
  mailbox,
  mailboxes,
  optBool,
  optInt,
  optStr,
  str,
  strList,
  type AgentTool,
  type ToolArgs,
} from "@otter/runtime/tool-input";

function withCalendar<T>(
  account: MailAccount,
  work: () => Effect.Effect<T, Error>,
): Effect.Effect<T, Error> {
  if (!account.capabilities?.calendar)
    return Effect.fail(new Error("This mailbox has no calendar."));
  if (turnedOffCalendars().has(account.id))
    return Effect.fail(
      new Error(`The user turned off ${account.email}'s calendar in Otter (Settings → Accounts).`),
    );
  return Effect.suspend(work).pipe(
    Effect.mapError((error) =>
      S.is(NoCalendarAccess)(error)
        ? new Error(
            `Otter may not use ${account.email}'s calendar yet: the user can allow it by signing in to the mailbox again (Settings → Accounts).`,
            { cause: error },
          )
        : error,
    ),
  );
}

/** The tools' calendar: the mailbox's default one, as Otter keeps it. */
const defaultCalendar = Effect.fn("Agents.defaultCalendar")(function* (account: MailAccount) {
  const [{ calendars }] = yield* calendar.listCalendars({ accountIds: [account.id] });
  const calendarId = calendars.find((c) => c.primary)?.id;
  if (!calendarId)
    return yield* Effect.fail(new Error(`Couldn't read ${account.email}'s calendars.`));
  return calendarId;
});

/** The default calendar's events, from those Otter keeps in sync. */
const storedEvents = Effect.fn("Agents.storedEvents")(function* (
  account: MailAccount,
  from: Date,
  to: Date,
  limit: number,
) {
  const calendarId = yield* defaultCalendar(account);
  const [range] = yield* calendar.listEvents({
    calendars: [{ accountId: account.id, calendarId }],
    from: from.toISOString(),
    to: to.toISOString(),
  });
  if (!range || "error" in range)
    return yield* Effect.fail(
      range?.error === "noAccess"
        ? new NoCalendarAccess({ message: range.message })
        : new Error(range?.message),
    );
  return range.events.slice(0, limit);
});

function instant(value: string, key: string): Date {
  const time = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00`) : new Date(value);
  if (Number.isNaN(time.getTime())) throw new Error(`"${key}" must be an ISO date or date-time.`);
  return time;
}

const RESPONSES: RsvpResponse[] = ["accepted", "declined", "tentative"];

function eventInput(args: ToolArgs): EventInput {
  for (const key of ["start", "end"]) {
    const value = optStr(args, key);
    if (value && !optBool(args, "allDay")) instant(value, key);
  }
  const input: EventInput = {
    title: optStr(args, "title"),
    start: optStr(args, "start"),
    end: optStr(args, "end"),
    allDay: optBool(args, "allDay"),
    timeZone: optStr(args, "timeZone"),
    location: optStr(args, "location"),
    description: typeof args.description === "string" ? args.description : undefined,
    attendees: strList(args, "attendees"),
    videoCall: optBool(args, "videoCall"),
  };
  return Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) as EventInput;
}

function describeEvent(event: Pick<CalendarEvent, "title" | "start" | "end">): string {
  return `“${event.title}”, ${event.start} – ${event.end}`;
}

function describeInput(input: EventInput): string {
  return Object.entries(input)
    .map(([key, value]) => `${key}: ${Array.isArray(value) ? value.join(", ") : String(value)}`)
    .join("\n");
}

const notifyNote = (notify: boolean) => (notify ? "Attendees are told." : "Attendees aren't told.");

const ACCOUNT = {
  type: "string",
  description: "The mailbox whose calendar it is, by address. Optional when there's only one.",
} as const;

const EVENT_FIELDS = {
  title: { type: "string" },
  start: {
    type: "string",
    description:
      "ISO date-time (2026-10-01T14:00, this device's time zone unless it has an offset), or a date for all-day events.",
  },
  end: {
    type: "string",
    description:
      "Same form as start. All-day events end the day after their last day. Left out: an hour (or a day) after the start; when moving an event, its length stays.",
  },
  allDay: { type: "boolean" },
  timeZone: { type: "string", description: "IANA zone for the times (Europe/Paris)." },
  location: { type: "string" },
  description: { type: "string" },
  attendees: {
    type: "array",
    items: { type: "string" },
    description: "Every attendee's address (replaces the list when changing an event).",
  },
  videoCall: {
    type: "boolean",
    description:
      "Adds an online meeting: Google Meet, or Teams on work and school Outlook mailboxes.",
  },
  notify: { type: "boolean", description: "Email the attendees about it (default true)." },
} as const;

export const calendarTools: AgentTool[] = [
  {
    name: "list_events",
    title: "List events",
    description:
      "Events in the calendars of every mailbox that has one (or those named), soonest first; recurring events as their occurrences. Default: the next 7 days.",
    input: {
      type: "object",
      properties: {
        accounts: { type: "array", items: { type: "string" }, description: "By address." },
        from: { type: "string", description: "ISO date or date-time; default now." },
        to: { type: "string", description: "Default 7 days after `from`." },
        query: { type: "string", description: "Words to find in the events." },
        limit: { type: "number", description: "Per calendar; default 50, at most 250." },
      },
    },
    readOnly: true,
    run: (args) =>
      Effect.gen(function* () {
        const off = turnedOffCalendars();
        const accounts = strList(args, "accounts")?.length
          ? yield* mailboxes(args, "accounts", "calendar")
          : (yield* listMailboxes()).filter(
              (a) => a.capabilities?.calendar && !a.signedOut && !off.has(a.id),
            );
        const fromArg = optStr(args, "from");
        const toArg = optStr(args, "to");
        const from = fromArg ? instant(fromArg, "from") : new Date(yield* Clock.currentTimeMillis);
        const to = toArg ? instant(toArg, "to") : new Date(from.getTime() + 7 * 86_400_000);
        const limit = optInt(args, "limit", 250) ?? 50;
        const query = optStr(args, "query");
        const lists = yield* Effect.forEach(
          accounts,
          (account) =>
            withCalendar(account, () =>
              query
                ? events.search(account.id, {
                    from: from.toISOString(),
                    to: to.toISOString(),
                    query,
                    limit,
                  })
                : storedEvents(account, from, to, limit),
            ).pipe(
              Effect.map((entries) => entries.map((e) => ({ account: account.email, ...e }))),
              Effect.result,
            ),
          { concurrency: 4 },
        );
        const errors = lists.flatMap((l) => (l._tag === "Failure" ? [l.failure.message] : []));
        if (errors.length > 0 && errors.length === lists.length)
          return yield* Effect.fail(new Error(errors.join("\n")));
        return {
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          ...(errors.length ? { errors } : {}),
          events: lists
            .flatMap((l) => (l._tag === "Success" ? l.success : []))
            .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
            .map((e) => ({
              ...e,
              description: e.description && e.description.slice(0, 1_000),
            })),
        };
      }),
  },
  {
    name: "get_event",
    title: "Read an event",
    description: "One event, whole: its time, place, description, attendees and their answers.",
    input: {
      type: "object",
      properties: { account: ACCOUNT, eventId: { type: "string" } },
      required: ["eventId"],
    },
    readOnly: true,
    run: (args) =>
      Effect.gen(function* () {
        const account = yield* mailbox(args, "account", "calendar");
        return yield* withCalendar(account, () =>
          events.get({ accountId: account.id, eventId: str(args, "eventId") }),
        );
      }),
  },
  {
    name: "create_event",
    title: "Add an event",
    permanent: true,
    description: "Adds an event to the mailbox's calendar, inviting any attendees.",
    input: {
      type: "object",
      properties: { account: ACCOUNT, ...EVENT_FIELDS },
      required: ["title", "start"],
    },
    run: (args, ctx) =>
      Effect.gen(function* () {
        const account = yield* mailbox(args, "account", "calendar");
        const input = eventInput(args);
        if (!input.title || !input.start)
          return yield* Effect.fail(new Error(`"title" and "start" are required.`));
        const notify = optBool(args, "notify") ?? true;
        return yield* withCalendar(account, () =>
          Effect.gen(function* () {
            yield* ctx.confirm(
              `Add to ${account.email}'s calendar\n${describeInput(input)}${input.attendees?.length ? `\n${notifyNote(notify)}` : ""}`,
            );
            const saved = yield* calendar.createEvent({
              accountId: account.id,
              calendarId: yield* defaultCalendar(account),
              input,
              notify,
            });
            ctx.changed?.({
              action: "created",
              title: saved.title,
              target: { kind: "event", id: saved.id, accountId: account.id, url: saved.htmlLink },
            });
            return saved;
          }),
        );
      }),
  },
  {
    name: "update_event",
    title: "Change an event",
    permanent: true,
    description: "Changes an event: only the fields given change.",
    input: {
      type: "object",
      properties: { account: ACCOUNT, eventId: { type: "string" }, ...EVENT_FIELDS },
      required: ["eventId"],
    },
    run: (args, ctx) =>
      Effect.gen(function* () {
        const account = yield* mailbox(args, "account", "calendar");
        const eventId = str(args, "eventId");
        const input = eventInput(args);
        if (Object.keys(input).length === 0)
          return yield* Effect.fail(new Error("Nothing to change."));
        const notify = optBool(args, "notify") ?? true;
        return yield* withCalendar(account, () =>
          Effect.gen(function* () {
            const event = yield* events.get({ accountId: account.id, eventId });
            yield* ctx.confirm(
              `Change ${describeEvent(event)} in ${account.email}'s calendar\n${describeInput(input)}${event.attendees.length ? `\n${notifyNote(notify)}` : ""}`,
            );
            const saved = yield* events.update({
              accountId: account.id,
              eventId,
              patch: input,
              notify,
            });
            ctx.changed?.({
              action: "updated",
              title: saved.title,
              target: { kind: "event", id: saved.id, accountId: account.id, url: saved.htmlLink },
            });
            return saved;
          }),
        );
      }),
  },
  {
    name: "delete_event",
    title: "Delete an event",
    permanent: true,
    description:
      "Deletes an event from the mailbox's calendar (for an invitation, decline it instead).",
    input: {
      type: "object",
      properties: {
        account: ACCOUNT,
        eventId: { type: "string" },
        notify: EVENT_FIELDS.notify,
      },
      required: ["eventId"],
    },
    run: (args, ctx) =>
      Effect.gen(function* () {
        const account = yield* mailbox(args, "account", "calendar");
        const eventId = str(args, "eventId");
        const notify = optBool(args, "notify") ?? true;
        return yield* withCalendar(account, () =>
          Effect.gen(function* () {
            const event = yield* events.get({ accountId: account.id, eventId });
            yield* ctx.confirm(
              `Delete ${describeEvent(event)} from ${account.email}'s calendar${event.attendees.length ? `\n${notifyNote(notify)}` : ""}`,
            );
            yield* events.remove({ accountId: account.id, eventId, notify });
            ctx.changed?.({
              action: "deleted",
              title: event.title,
              target: { kind: "event", id: event.id, accountId: account.id, url: event.htmlLink },
            });
            return { deleted: true };
          }),
        );
      }),
  },
  {
    name: "respond_to_event",
    title: "Answer an invitation",
    permanent: true,
    description: "Accepts, declines or tentatively accepts an invitation; the organizer is told.",
    input: {
      type: "object",
      properties: {
        account: ACCOUNT,
        eventId: { type: "string" },
        response: { type: "string", enum: RESPONSES },
      },
      required: ["eventId", "response"],
    },
    run: (args, ctx) =>
      Effect.gen(function* () {
        const account = yield* mailbox(args, "account", "calendar");
        const eventId = str(args, "eventId");
        const response = str(args, "response") as RsvpResponse;
        if (!RESPONSES.includes(response))
          return yield* Effect.fail(
            new Error(`"response" must be one of ${RESPONSES.join(", ")}.`),
          );
        return yield* withCalendar(account, () =>
          Effect.gen(function* () {
            const event = yield* events.get({ accountId: account.id, eventId });
            yield* ctx.confirm(`Answer ${describeEvent(event)} in ${account.email}: ${response}`);
            const saved = yield* events.respond({ accountId: account.id, eventId, response });
            ctx.changed?.({
              action: "updated",
              title: saved.title,
              target: { kind: "event", id: saved.id, accountId: account.id, url: saved.htmlLink },
            });
            return saved;
          }),
        );
      }),
  },
];
