/**
 * The mailbox's Outlook calendar (its default one), through Graph:
 * invitations answered in place (the organizer is told), and its events for
 * the agents' tools. Times come back in UTC (`Prefer: outlook.timezone`); a
 * sign-in that may not use the calendar gets NoCalendarAccess, and
 * services/calendar-invites.ts replies by email instead.
 */

import { recordKey } from "@otter/contracts/formats";
import * as Option from "effect/Option";
import * as G from "effect/SchemaGetter";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import {
  connectionFailure,
  ProviderRefused,
  ProviderSignedOut,
} from "@otter/runtime/connections/provider-failure";
import { OUTLOOK_SIGNED_OUT_MESSAGE } from "@otter/runtime/identity/microsoft";
import { evaluate, asError } from "@otter/runtime/effects";
import {
  CalendarSyncExpired,
  CalendarWriteUncertain,
  NoCalendarAccess,
  type CalendarFailure,
  type CalendarChanges,
  type CalendarPushTarget,
  type BusyBlock,
  type CalendarEvent,
  type CalendarInfo,
  type Repeat,
  type RespondOptions,
  type EventInput,
  type RsvpResponse,
} from "./provider.ts";
import { findMeetingLink } from "@otter/contracts";
import { wallClock } from "./wall-clock.ts";
import { logger } from "@otter/runtime/logger";
import { mailboxSession, type MailboxSession } from "@otter/runtime/connections/session";
import { beginCalendarWatch, calendarGuard } from "./calendar-watch.ts";
import * as state from "@otter/runtime/connections/state";
import {
  GraphError,
  askGraph,
  tellGraph,
  isNotFound,
  isNetworkError,
  isUnresolvedNotificationUrl,
  type GraphInit,
  type Page,
} from "@otter/runtime/connections/graph";

const UTC = 'outlook.timezone="UTC"';

function accessError(err: Error): Error | CalendarFailure {
  if (err instanceof GraphError) {
    if (
      err.status === 403 &&
      /AccessDenied|Authorization_RequestDenied|scope|privilege/i.test(`${err.code} ${err.message}`)
    )
      return new NoCalendarAccess(err.message);
    return err.reason;
  }
  if (err instanceof CalendarWriteUncertain) return err;
  if (isNetworkError(err)) return connectionFailure(err);
  if (err.message.includes(OUTLOOK_SIGNED_OUT_MESSAGE))
    return new ProviderSignedOut({ message: err.message });
  return err;
}
const calendarGraph = <A>(
  answer: S.ConstraintDecoder<A>,
  accountId: string,
  path: string,
  init: GraphInit = {},
) =>
  askGraph(answer, accountId, path, { ...init, prefer: [UTC, ...(init.prefer ?? [])] }).pipe(
    Effect.mapError(accessError),
  );
const eventWrite = {
  onUncertain: (cause: unknown) =>
    new CalendarWriteUncertain({ message: asError(cause).message, cause }),
  retryOn429: true,
};
const writeGraph = Effect.fnUntraced(function* (accountId: string, path: string, init: GraphInit) {
  const owner = mailboxSession(accountId);
  yield* tellGraph(accountId, path, { ...init, prefer: [UTC], ...eventWrite }).pipe(
    Effect.mapError(accessError),
  );
  yield* evaluate(owner.assertActive);
});

const str = S.optional(S.String).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
const flag = S.optional(S.Boolean).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
const time = S.Struct({ dateTime: str, timeZone: str });
type ApiTime = typeof time.Type;
const emailAddress = S.optional(S.NullOr(S.Struct({ address: str, name: str })));
const status = S.optional(S.NullOr(S.Struct({ response: str })));
const eventAnswer = S.Struct({
  id: S.String,
  subject: str,
  bodyPreview: str,
  start: S.optional(S.NullOr(time)),
  end: S.optional(S.NullOr(time)),
  isAllDay: flag,
  isCancelled: flag,
  isOrganizer: flag,
  showAs: str,
  location: S.optional(S.NullOr(S.Struct({ displayName: str }))),
  organizer: S.optional(S.NullOr(S.Struct({ emailAddress }))),
  attendees: S.optional(S.NullOr(S.mutable(S.Array(S.Struct({ emailAddress, status }))))),
  responseStatus: status,
  onlineMeeting: S.optional(S.NullOr(S.Struct({ joinUrl: str }))),
  onlineMeetingUrl: str,
  webLink: str,
  type: str,
  seriesMasterId: str,
  isReminderOn: flag,
  reminderMinutesBeforeStart: S.optional(S.Finite).pipe(
    S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
  ),
  "@removed": S.optional(S.Unknown),
});
type ApiEvent = typeof eventAnswer.Type;
const pageItems = <A>(item: S.Decoder<A>) =>
  S.optional(S.Unknown).pipe(
    S.decode({
      decode: G.transformOptional((value) => Option.some(Option.getOrUndefined(value) ?? [])),
      encode: G.passthrough(),
    }),
    S.decodeTo(S.mutable(S.Array(item))),
  );
const eventPage = S.Struct({
  value: pageItems(eventAnswer),
  "@odata.nextLink": str,
  "@odata.deltaLink": str,
});

const EVENT_FIELDS =
  "id,subject,bodyPreview,start,end,isAllDay,isCancelled,isOrganizer,showAs,location,organizer,attendees,responseStatus,onlineMeeting,onlineMeetingUrl,webLink,type,seriesMasterId,isReminderOn,reminderMinutesBeforeStart";

/** Outlook's own default for new events. */
const DEFAULT_REMINDER = 15;

function asResponse(response: string | undefined): RsvpResponse | "needsAction" {
  if (response === "accepted" || response === "organizer") return "accepted";
  if (response === "declined") return "declined";
  if (response === "tentativelyAccepted") return "tentative";
  return "needsAction";
}

const ACTION: Record<RsvpResponse, string> = {
  accepted: "accept",
  declined: "decline",
  tentative: "tentativelyAccept",
};

const eventPath = (id: string) => `/me/events/${encodeURIComponent(id)}`;

const lookup = Effect.fnUntraced(function* (
  accountId: string,
  uid: string,
): Effect.fn.Return<ApiEvent | null, Error | CalendarFailure> {
  const filter = encodeURIComponent(`iCalUId eq '${uid.replace(/'/g, "''")}'`);
  const found = yield* calendarGraph(
    eventPage,
    accountId,
    `/me/events?$filter=${filter}&$select=${EVENT_FIELDS}&$top=1`,
  );
  return found.value?.[0] ?? null;
});

export const findEvent = Effect.fnUntraced(function* (
  accountId: string,
  uid: string,
): Effect.fn.Return<
  { response: RsvpResponse | "needsAction"; htmlLink: string | null } | null,
  Error | CalendarFailure
> {
  const found = yield* lookup(accountId, uid);
  if (!found) return null;
  return { response: asResponse(found.responseStatus?.response), htmlLink: found.webLink ?? null };
});

const answer = Effect.fnUntraced(function* (
  accountId: string,
  eventId: string,
  response: RsvpResponse,
  comment?: string,
) {
  yield* writeGraph(accountId, `${eventPath(eventId)}/${ACTION[response]}`, {
    method: "POST",
    body: { sendResponse: true, ...(comment ? { comment } : {}) },
  });
});

export const respond = Effect.fnUntraced(function* (
  accountId: string,
  uid: string,
  response: RsvpResponse,
): Effect.fn.Return<boolean, Error | CalendarFailure> {
  const owner = mailboxSession(accountId);
  const found = yield* lookup(accountId, uid);
  yield* evaluate(owner.assertActive);
  if (!found) return false;
  yield* answer(accountId, found.id, response);
  return true;
});

function isoTime(time: ApiTime | null | undefined, allDay: boolean): string {
  if (!time?.dateTime) return "";
  if (allDay) return time.dateTime.slice(0, 10);
  return new Date(`${time.dateTime.replace(/\.\d+$/, "")}Z`).toISOString();
}

function toEvent(e: ApiEvent): CalendarEvent {
  const allDay = e.isAllDay === true;
  return {
    id: e.id,
    title: e.subject || "(no title)",
    start: isoTime(e.start, allDay),
    end: isoTime(e.end, allDay),
    allDay,
    location: e.location?.displayName || null,
    description: e.bodyPreview || null,
    status: e.isCancelled ? "cancelled" : e.showAs === "tentative" ? "tentative" : "confirmed",
    organizer: e.organizer?.emailAddress?.address ?? null,
    attendees: (e.attendees ?? [])
      .filter((a) => a.emailAddress?.address)
      .map((a) => ({
        email: a.emailAddress!.address!,
        ...(a.emailAddress?.name ? { name: a.emailAddress.name } : {}),
        response: asResponse(a.status?.response),
      })),
    response: e.isOrganizer ? null : asResponse(e.responseStatus?.response),
    meetingLink:
      e.onlineMeeting?.joinUrl ??
      e.onlineMeetingUrl ??
      findMeetingLink(e.location?.displayName, e.bodyPreview),
    htmlLink: e.webLink ?? null,
    recurring: e.type !== undefined ? e.type !== "singleInstance" : Boolean(e.seriesMasterId),
    seriesId: e.seriesMasterId ?? (e.type === "seriesMaster" ? e.id : null),
    reminders:
      e.isReminderOn === undefined
        ? null
        : e.isReminderOn
          ? [e.reminderMinutesBeforeStart ?? DEFAULT_REMINDER]
          : [],
  };
}

const DAY_MS = 86_400_000;

/** UTC, except a repeating event's times: its wall clock in its zone, so it keeps the hour over DST. */
function apiTime(value: string, allDay: boolean, timeZone: string, repeats = false): ApiTime {
  if (allDay) return { dateTime: `${value.slice(0, 10)}T00:00:00`, timeZone };
  if (repeats) return { dateTime: wallClock(value, timeZone).dateTime, timeZone };
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) throw new Error(`Not a date-time: ${value}`);
  return { dateTime: time.toISOString().slice(0, 19), timeZone: "UTC" };
}

function duration(event: ApiEvent | undefined): number {
  const start = event?.start?.dateTime;
  const end = event?.end?.dateTime;
  const ms = start && end ? Date.parse(`${end}Z`) - Date.parse(`${start}Z`) : NaN;
  return ms > 0 ? ms : event?.isAllDay ? DAY_MS : 3_600_000;
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** How it repeats, as Graph's recurrence, from the day it starts in its time zone, without end. */
function repeatPattern(repeat: Repeat, start: string, timeZone: string) {
  const day = wallClock(start, timeZone);
  const pattern = {
    daily: { type: "daily", interval: 1 },
    weekdays: { type: "weekly", interval: 1, daysOfWeek: WEEKDAYS.slice(1, 6) },
    weekly: { type: "weekly", interval: 1, daysOfWeek: [WEEKDAYS[day.weekday]] },
    monthly: { type: "absoluteMonthly", interval: 1, dayOfMonth: day.day },
    yearly: { type: "absoluteYearly", interval: 1, dayOfMonth: day.day, month: day.month },
  }[repeat];
  return { pattern, range: { type: "noEnd", startDate: day.date, recurrenceTimeZone: timeZone } };
}

const given = <T>(value: T | undefined, write: (value: T) => Record<string, unknown>) =>
  value === undefined ? {} : write(value);

function apiBody(input: EventInput, current?: ApiEvent): Record<string, unknown> {
  return {
    ...given(input.title, (subject) => ({ subject })),
    ...given(input.location, (displayName) => ({ location: { displayName } })),
    ...given(input.description, (content) => ({ body: { contentType: "text", content } })),
    ...given(input.attendees, (attendees) => ({
      attendees: attendees.map((address) => ({ emailAddress: { address }, type: "required" })),
    })),
    ...given(input.allDay, (isAllDay) => ({ isAllDay })),
    ...apiTimes(input, current),
    ...(input.videoCall
      ? { isOnlineMeeting: true, onlineMeetingProvider: "teamsForBusiness" }
      : {}),
    ...given(input.reminders, ([minutes]) =>
      minutes === undefined
        ? { isReminderOn: false }
        : { isReminderOn: true, reminderMinutesBeforeStart: minutes },
    ),
  };
}

function apiTimes(input: EventInput, current?: ApiEvent): Record<string, unknown> {
  const { start, end, repeat } = input;
  const allDay = input.allDay ?? current?.isAllDay ?? false;
  const timeZone = input.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const recurrence = repeat && start ? repeatPattern(repeat, start, timeZone) : null;
  const time = (value: string) => apiTime(value, allDay, timeZone, recurrence !== null);
  if (start === undefined) return given(end, (value) => ({ end: time(value) }));
  return {
    ...(recurrence ? { recurrence } : {}),
    start: time(start),
    end: time(end ?? endAfter(start, allDay, current)),
  };
}

function endAfter(start: string, allDay: boolean, current?: ApiEvent): string {
  const usualLength = allDay ? DAY_MS : 3_600_000;
  const length = current ? duration(current) : usualLength;
  if (!allDay) return new Date(new Date(start).getTime() + length).toISOString();
  const firstDay = Date.parse(`${start.slice(0, 10)}T00:00:00Z`);
  return new Date(firstDay + length).toISOString().slice(0, 10);
}

const fetchEvent = Effect.fnUntraced(function* (
  accountId: string,
  eventId: string,
  assertActive?: () => void,
): Effect.fn.Return<ApiEvent, Error | CalendarFailure> {
  return yield* calendarGraph(
    eventAnswer,
    accountId,
    `${eventPath(eventId)}?$select=${EVENT_FIELDS}`,
    {
      assertActive,
    },
  );
});

// Outlook's named calendar colors, as Outlook shows them.
const NAMED_COLORS: Record<string, string> = {
  lightBlue: "#5ea3e0",
  lightGreen: "#5ebd73",
  lightOrange: "#f5a64a",
  lightGray: "#a6a6a6",
  lightYellow: "#e8c43c",
  lightTeal: "#4cb8b8",
  lightPink: "#e57ab8",
  lightBrown: "#b58a68",
  lightRed: "#e06666",
  maxColor: "#7f7f7f",
};

const calendarAnswer = S.Struct({
  id: S.String,
  name: str,
  hexColor: str,
  color: str,
  isDefaultCalendar: flag,
  canEdit: flag,
  owner: S.optional(S.NullOr(S.Struct({ address: str }))),
  allowedOnlineMeetingProviders: S.optional(S.NullOr(S.mutable(S.Array(S.String)))),
});
type ApiCalendar = typeof calendarAnswer.Type;
const calendarPage = S.Struct({
  value: pageItems(calendarAnswer),
  "@odata.nextLink": str,
});
export const listCalendars = Effect.fnUntraced(function* (
  accountId: string,
  assertActive?: () => void,
): Effect.fn.Return<CalendarInfo[], Error | CalendarFailure> {
  const check = calendarGuard(accountId, assertActive);
  const items: ApiCalendar[] = [];
  let next: string | undefined =
    "/me/calendars?$select=id,name,hexColor,color,isDefaultCalendar,canEdit,owner,allowedOnlineMeetingProviders&$top=100";
  while (next) {
    yield* evaluate(check);
    const page: Page<ApiCalendar> = yield* calendarGraph(calendarPage, accountId, next, {
      assertActive: check,
    });
    yield* evaluate(check);
    items.push(...(page.value ?? []));
    next = page["@odata.nextLink"];
  }
  return items
    .map((c) => ({
      id: c.id,
      name: c.name || "Calendar",
      color: c.hexColor || (c.color ? (NAMED_COLORS[c.color] ?? null) : null),
      primary: Boolean(c.isDefaultCalendar),
      writable: c.canEdit !== false,
      hiddenByDefault: false,
      owned:
        Boolean(c.isDefaultCalendar) || c.owner?.address?.toLowerCase() === accountId.toLowerCase(),
      // Work and school mailboxes; personal ones have no Teams meetings to add.
      meetings: c.allowedOnlineMeetingProviders?.includes("teamsForBusiness")
        ? ("teams" as const)
        : null,
      reminders: [DEFAULT_REMINDER],
      reminderLimit: 1,
    }))
    .sort((a, b) => Number(b.primary) - Number(a.primary));
});

export const listEvents = Effect.fnUntraced(function* (
  accountId: string,
  range: { from: string; to: string; query?: string; limit: number; calendarId?: string },
): Effect.fn.Return<CalendarEvent[], Error | CalendarFailure> {
  const params = yield* evaluate(
    () =>
      new URLSearchParams({
        startDateTime: new Date(range.from).toISOString(),
        endDateTime: new Date(range.to).toISOString(),
        $orderby: "start/dateTime",
        $select: EVENT_FIELDS,
        // calendarView can't search: look through more, then keep the matches.
        $top: String(range.query ? Math.max(range.limit, 250) : range.limit),
      }),
  );
  const data = yield* calendarGraph(
    eventPage,
    accountId,
    `${range.calendarId ? `/me/calendars/${encodeURIComponent(range.calendarId)}` : "/me"}/calendarView?${params.toString()}`,
  );
  const query = range.query?.toLowerCase();
  return yield* evaluate(() =>
    (data.value ?? [])
      .filter(
        (e) =>
          !query ||
          [e.subject, e.location?.displayName, e.bodyPreview].some((text) =>
            text?.toLowerCase().includes(query),
          ),
      )
      .slice(0, range.limit)
      .map(toEvent),
  );
});

/** The calendar view's delta: the token is its deltaLink, which keeps the range. */
export const syncEvents = Effect.fnUntraced(function* (
  accountId: string,
  calendarId: string,
  request: { from: string; to: string; token: string | null },
  assertActive?: () => void,
): Effect.fn.Return<CalendarChanges, Error | CalendarFailure | CalendarSyncExpired> {
  const check = calendarGuard(accountId, assertActive);
  const params = yield* evaluate(
    () =>
      new URLSearchParams({
        startDateTime: new Date(request.from).toISOString(),
        endDateTime: new Date(request.to).toISOString(),
      }),
  );
  let next: string | undefined =
    request.token ?? `/me/calendars/${encodeURIComponent(calendarId)}/calendarView/delta?${params}`;
  const changes: CalendarChanges = { events: [], removed: [], token: null };
  const masters = new Map<string, ApiEvent | null>();
  const occurrences: ApiEvent[] = [];
  while (next) {
    yield* evaluate(check);
    const result: Result.Result<Page<ApiEvent>, Error> = yield* Effect.result(
      calendarGraph(eventPage, accountId, next, {
        prefer: ["odata.maxpagesize=1000"],
        assertActive: check,
      }),
    );
    if (Result.isFailure(result)) {
      const err = result.failure;
      yield* evaluate(check);
      // An old delta is gone (410); one Graph can't read any more is "badly formed" (400).
      if (
        request.token &&
        err instanceof ProviderRefused &&
        (err.status === 410 || err.status === 400)
      )
        return yield* Effect.fail(new CalendarSyncExpired(err.message));
      return yield* Effect.fail(err);
    }
    const page: Page<ApiEvent> = result.success;
    yield* evaluate(check);
    for (const item of page.value ?? []) {
      if (item["@removed"] || item.isCancelled) changes.removed.push(item.id);
      else if (item.type === "seriesMaster") masters.set(item.id, item);
      // The delta gives a series' plain occurrences only their times: the rest is the series'.
      else if (item.type === "occurrence" && item.subject === undefined) occurrences.push(item);
      else changes.events.push(yield* evaluate(() => toEvent(item)));
    }
    next = page["@odata.nextLink"];
    changes.token = page["@odata.deltaLink"] ?? null;
  }
  for (const item of occurrences) {
    yield* evaluate(check);
    const masterId = item.seriesMasterId;
    if (!masterId) continue;
    if (!masters.has(masterId))
      masters.set(
        masterId,
        yield* fetchEvent(accountId, masterId, check).pipe(
          Effect.catchTag("ProviderNotFound", () => Effect.succeed(null)),
        ),
      );
    yield* evaluate(check);
    const master = masters.get(masterId);
    if (master)
      changes.events.push(
        yield* evaluate(() => toEvent({ ...master, webLink: undefined, ...item })),
      );
    else changes.removed.push(item.id);
  }
  return changes;
});

/**
 * One Graph subscription to the mailbox's events, every calendar's, as mail's
 * (`watch.ts`): to the relay's calendar address, renewed a day before it lapses.
 */
const subscription = S.StructWithRest(
  S.Struct({
    id: S.String,
    notificationUrl: S.String,
    expiration: S.Finite,
  }),
  [S.Record(recordKey, S.Unknown)],
);
type Subscription = typeof subscription.Type;

const LIFETIME_MS = 70 * 60 * 60_000;
const RENEW_BEFORE_MS = 24 * 60 * 60_000;
const subscriptionKey = (accountId: string) => `outlookCalendarSubscription:${accountId}`;
const decodeSubscription = S.decodeUnknownSync(subscription);

function readSubscription(accountId: string): Subscription | null {
  try {
    return decodeSubscription(JSON.parse(state.getKv(subscriptionKey(accountId)) || "null"));
  } catch {
    return null;
  }
}
const subscriptionAnswer = S.Struct({ id: S.String });

export const watchEvents = Effect.fnUntraced(function* (
  accountId: string,
  _calendarIds: string[],
  target: CalendarPushTarget,
  assertActive?: () => void,
): Effect.fn.Return<boolean, Error | CalendarFailure> {
  const { owner, check } = yield* evaluate(() => beginCalendarWatch(accountId, assertActive));
  const current = readSubscription(accountId);
  if (
    current?.notificationUrl === target.notificationUrl &&
    current.expiration - Date.now() > RENEW_BEFORE_MS
  )
    return true;
  const expiration = Date.now() + LIFETIME_MS;
  const expirationDateTime = new Date(expiration).toISOString();
  let created: string | undefined;
  const saved = yield* Effect.result(
    Effect.gen(function* () {
      let id: string | undefined;
      if (current?.notificationUrl === target.notificationUrl) {
        const renewed = yield* Effect.result(
          tellGraph(accountId, `/subscriptions/${encodeURIComponent(current.id)}`, {
            method: "PATCH",
            body: { expirationDateTime },
            assertActive: check,
          }),
        );
        if (Result.isSuccess(renewed)) id = current.id;
        else if (!isNotFound(renewed.failure)) return yield* Effect.fail(renewed.failure);
      }
      yield* evaluate(check);
      if (!id) {
        created = (yield* askGraph(subscriptionAnswer, accountId, "/subscriptions", {
          method: "POST",
          assertActive: check,
          body: {
            changeType: "created,updated,deleted",
            notificationUrl: target.notificationUrl,
            resource: "me/events",
            expirationDateTime,
            clientState: target.token,
          },
        })).id;
        yield* evaluate(check);
        if (!created) return yield* Effect.fail(new Error("Missing Outlook subscription id."));
        id = created;
      }
      yield* evaluate(() =>
        state.setKv(
          subscriptionKey(accountId),
          JSON.stringify({
            ...(current?.id === id ? current : {}),
            id,
            notificationUrl: target.notificationUrl,
            expiration,
          } satisfies Subscription),
        ),
      );
    }).pipe(
      Effect.onError(() => (created ? endSubscription(owner, created) : Effect.void)),
      Effect.uninterruptible,
    ),
  );
  if (Result.isFailure(saved)) {
    const err = saved.failure;

    yield* evaluate(check);
    if (isUnresolvedNotificationUrl(err))
      logger.warn("calendar-watch", "Outlook couldn't reach the relay; polling the calendar", {
        accountId,
        error: String(err),
      });
    else logger.failure("calendar-watch", `Couldn't watch ${accountId}'s calendar`, err);
    return false;
  }
  if (current && created && current.id !== created)
    yield* endSubscription(owner, current.id, check);
  yield* evaluate(check);
  return true;
});

const endSubscription = Effect.fnUntraced(function* (
  owner: MailboxSession,
  id: string,
  assertActive = owner.assertActive,
) {
  if (!owner.current()) return;
  yield* tellGraph(owner.accountId, `/subscriptions/${encodeURIComponent(id)}`, {
    method: "DELETE",
    assertActive,
  }).pipe(Effect.ignore);
});

export const stopWatchingEvents = Effect.fnUntraced(function* (
  accountId: string,
  assertActive?: () => void,
): Effect.fn.Return<void, Error | CalendarFailure> {
  const { owner, check } = yield* evaluate(() => beginCalendarWatch(accountId, assertActive));
  const current = readSubscription(accountId);
  yield* evaluate(() => state.setKv(subscriptionKey(accountId), ""));
  if (current) yield* endSubscription(owner, current.id, check);
});

export const getEvent = Effect.fnUntraced(function* (
  accountId: string,
  eventId: string,
): Effect.fn.Return<CalendarEvent, Error | CalendarFailure> {
  const event = yield* fetchEvent(accountId, eventId);
  return yield* evaluate(() => toEvent(event));
});

export const createEvent = Effect.fnUntraced(function* (
  accountId: string,
  input: EventInput,
  _notify: boolean,
  calendarId?: string,
): Effect.fn.Return<CalendarEvent, Error | CalendarFailure> {
  const owner = mailboxSession(accountId);
  const body = yield* evaluate(() => apiBody(input));
  const path = calendarId ? `/me/calendars/${encodeURIComponent(calendarId)}/events` : "/me/events";
  const create = calendarGraph(eventAnswer, accountId, path, {
    method: "POST",
    body,
    ...eventWrite,
  });
  const result = yield* Effect.result(create);
  if (Result.isSuccess(result)) {
    yield* evaluate(owner.assertActive);
    return yield* evaluate(() => toEvent(result.success));
  }
  const err = result.failure;
  // Personal accounts can't make Teams meetings: the event without one.
  if (!(err instanceof ProviderRefused) || err.status !== 400 || !body.isOnlineMeeting)
    return yield* Effect.fail(err);
  yield* evaluate(owner.assertActive);
  delete body.isOnlineMeeting;
  delete body.onlineMeetingProvider;
  const event = yield* create;
  yield* evaluate(owner.assertActive);
  return yield* evaluate(() => toEvent(event));
});

export const updateEvent = Effect.fnUntraced(function* (
  accountId: string,
  eventId: string,
  patch: EventInput,
  _notify: boolean,
): Effect.fn.Return<CalendarEvent, Error | CalendarFailure> {
  const owner = mailboxSession(accountId);
  const current = patch.start || patch.end ? yield* fetchEvent(accountId, eventId) : undefined;
  yield* evaluate(owner.assertActive);
  yield* writeGraph(accountId, eventPath(eventId), {
    method: "PATCH",
    body: yield* evaluate(() => apiBody(patch, current)),
  });
  yield* evaluate(owner.assertActive);
  return yield* getEvent(accountId, eventId);
});

export const deleteEvent = Effect.fnUntraced(function* (
  accountId: string,
  eventId: string,
  notify: boolean,
): Effect.fn.Return<void, Error | CalendarFailure> {
  const owner = mailboxSession(accountId);
  const remove: Effect.Effect<void, Error | CalendarFailure> = Effect.gen(function* () {
    const event = yield* fetchEvent(accountId, eventId);
    yield* evaluate(owner.assertActive);
    if (notify && event.isOrganizer && (event.attendees?.length ?? 0) > 0) {
      yield* writeGraph(accountId, `${eventPath(eventId)}/cancel`, {
        method: "POST",
        body: { comment: "" },
      });
      return;
    }
    yield* writeGraph(accountId, eventPath(eventId), { method: "DELETE" });
  });
  yield* remove.pipe(Effect.catchTag("ProviderNotFound", () => Effect.void));
});

export const respondToEvent = Effect.fnUntraced(function* (
  accountId: string,
  eventId: string,
  response: RsvpResponse,
  _calendarId?: string,
  options: RespondOptions = {},
): Effect.fn.Return<CalendarEvent, Error | CalendarFailure> {
  const owner = mailboxSession(accountId);
  const before = yield* fetchEvent(accountId, eventId);
  yield* evaluate(owner.assertActive);
  const target = options.allEvents && before.seriesMasterId ? before.seriesMasterId : eventId;
  yield* answer(accountId, target, response, options.comment);
  yield* evaluate(owner.assertActive);
  return yield* getEvent(accountId, eventId).pipe(
    Effect.catchTag("ProviderNotFound", () => evaluate(() => ({ ...toEvent(before), response }))),
  );
});
const scheduleAnswer = S.Struct({
  value: S.optional(
    S.NullOr(
      S.mutable(
        S.Array(
          S.Struct({
            scheduleId: S.String,
            scheduleItems: S.optional(
              S.NullOr(
                S.mutable(
                  S.Array(
                    S.Struct({
                      status: str,
                      subject: str,
                      isPrivate: flag,
                      start: S.optional(S.NullOr(time)),
                      end: S.optional(S.NullOr(time)),
                    }),
                  ),
                ),
              ),
            ),
            error: S.optional(S.Unknown),
          }),
        ),
      ),
    ),
  ),
});
const utc = (time: ApiTime | null | undefined) =>
  time?.dateTime ? new Date(`${time.dateTime.replace(/Z$/, "")}Z`).toISOString() : "";

export const schedule = Effect.fnUntraced(function* (
  accountId: string,
  emails: string[],
  range: { from: string; to: string },
): Effect.fn.Return<Record<string, BusyBlock[] | null>, Error | CalendarFailure> {
  const at = (iso: string) => ({
    dateTime: new Date(iso).toISOString().slice(0, 19),
    timeZone: "UTC",
  });
  const data = yield* calendarGraph(scheduleAnswer, accountId, "/me/calendar/getSchedule", {
    method: "POST",
    body: yield* evaluate(() => ({
      schedules: emails,
      startTime: at(range.from),
      endTime: at(range.to),
    })),
  });
  const byEmail = new Map((data.value ?? []).map((s) => [s.scheduleId.toLowerCase(), s]));
  return yield* evaluate(() =>
    Object.fromEntries(
      emails.map((email) => {
        const found = byEmail.get(email.toLowerCase());
        if (!found || found.error) return [email, null];
        const items = (found.scheduleItems ?? []).filter((i) => i.status && i.status !== "free");
        return [
          email,
          items.map((i) => ({
            start: utc(i.start),
            end: utc(i.end),
            title: !i.isPrivate && i.subject ? i.subject : null,
          })),
        ];
      }),
    ),
  );
});
