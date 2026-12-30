import * as Clock from "effect/Clock";
import { recordKey } from "@otter/contracts/formats";
import { OperationFailed } from "@otter/contracts/failures";
import * as Option from "effect/Option";
import * as G from "effect/SchemaGetter";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import { asError } from "@otter/runtime/effects";
import {
  CalendarSyncExpired,
  CalendarWriteUncertain,
  NoCalendarAccess,
  type CalendarFailure,
  type CalendarStorageFailure,
  calendarValue,
  isCalendarCancellation,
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
  type graphRequestFailure,
  askGraph,
  tellGraph,
  isNotFound,
  isUnresolvedNotificationUrl,
  type GraphInit,
  type Page,
} from "@otter/runtime/connections/graph";

const UTC = 'outlook.timezone="UTC"';

function accessError(err: ReturnType<typeof graphRequestFailure>): CalendarFailure {
  if (
    err._tag === "ProviderRefused" &&
    err.status === 403 &&
    /AccessDenied|Authorization_RequestDenied|scope|privilege/i.test(`${err.code} ${err.message}`)
  )
    return new NoCalendarAccess({ message: err.message });
  if (err._tag === "OperationFailed" && isCalendarCancellation(err.cause)) return err.cause;
  if (err._tag === "SendUncertain") throw err;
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
  yield* calendarValue(owner.assertActive);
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
): Effect.fn.Return<ApiEvent | null, CalendarFailure> {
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
  CalendarFailure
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
): Effect.fn.Return<boolean, CalendarFailure> {
  const owner = mailboxSession(accountId);
  const found = yield* lookup(accountId, uid);
  yield* calendarValue(owner.assertActive);
  if (!found) return false;
  yield* answer(accountId, found.id, response);
  return true;
});

/** Graph's UTC times carry no Z, except in the changes a delta link answers. */
const utcTime = (dateTime: string) => new Date(dateTime.replace(/(\.\d+)?Z?$/, "Z"));

function isoTime(time: ApiTime | null | undefined, allDay: boolean): string {
  if (!time?.dateTime) return "";
  if (allDay) return time.dateTime.slice(0, 10);
  return utcTime(time.dateTime).toISOString();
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

function apiTime(value: string, allDay: boolean, timeZone: string, repeats = false): ApiTime {
  if (allDay) return { dateTime: `${value.slice(0, 10)}T00:00:00`, timeZone };
  if (repeats) return { dateTime: wallClock(value, timeZone).dateTime, timeZone };
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) throw new RangeError(`Not a date-time: ${value}`);
  return { dateTime: time.toISOString().slice(0, 19), timeZone: "UTC" };
}

function duration(event: ApiEvent | undefined): number {
  const start = event?.start?.dateTime;
  const end = event?.end?.dateTime;
  const ms = start && end ? Date.parse(`${end}Z`) - Date.parse(`${start}Z`) : NaN;
  return ms > 0 ? ms : event?.isAllDay ? DAY_MS : 3_600_000;
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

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
): Effect.fn.Return<ApiEvent, CalendarFailure> {
  return yield* calendarGraph(
    eventAnswer,
    accountId,
    `${eventPath(eventId)}?$select=${EVENT_FIELDS}`,
    {
      assertActive,
    },
  );
});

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
): Effect.fn.Return<CalendarInfo[], CalendarFailure> {
  const check = calendarGuard(accountId, assertActive);
  const items: ApiCalendar[] = [];
  let next: string | undefined =
    "/me/calendars?$select=id,name,hexColor,color,isDefaultCalendar,canEdit,owner,allowedOnlineMeetingProviders&$top=100";
  while (next) {
    yield* calendarValue(check);
    const page: Page<ApiCalendar> = yield* calendarGraph(calendarPage, accountId, next, {
      assertActive: check,
    });
    yield* calendarValue(check);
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
): Effect.fn.Return<CalendarEvent[], CalendarFailure> {
  const params = yield* calendarValue(
    () =>
      new URLSearchParams({
        startDateTime: new Date(range.from).toISOString(),
        endDateTime: new Date(range.to).toISOString(),
        $orderby: "start/dateTime",
        $select: EVENT_FIELDS,
        $top: String(range.query ? Math.max(range.limit, 250) : range.limit),
      }),
  );
  const data = yield* calendarGraph(
    eventPage,
    accountId,
    `${range.calendarId ? `/me/calendars/${encodeURIComponent(range.calendarId)}` : "/me"}/calendarView?${params.toString()}`,
  );
  const query = range.query?.toLowerCase();
  return yield* calendarValue(() =>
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

export const syncEvents = Effect.fnUntraced(function* (
  accountId: string,
  calendarId: string,
  request: { from: string; to: string; token: string | null },
  assertActive?: () => void,
): Effect.fn.Return<CalendarChanges, CalendarFailure | CalendarSyncExpired> {
  const check = calendarGuard(accountId, assertActive);
  const params = yield* calendarValue(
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
    yield* calendarValue(check);
    const page: Page<ApiEvent> = yield* calendarGraph(eventPage, accountId, next, {
      prefer: ["odata.maxpagesize=1000"],
      assertActive: check,
    }).pipe(
      Effect.tapError(() => calendarValue(check)),
      Effect.catchTag("ProviderRefused", (error) =>
        Effect.fail(
          request.token && (error.status === 410 || error.status === 400)
            ? new CalendarSyncExpired(error.message)
            : error,
        ),
      ),
    );
    yield* calendarValue(check);
    for (const item of page.value ?? []) {
      if (item["@removed"] || item.isCancelled) changes.removed.push(item.id);
      else if (item.type === "seriesMaster") masters.set(item.id, item);
      else if (item.type === "occurrence" && item.subject === undefined) occurrences.push(item);
      else changes.events.push(yield* calendarValue(() => toEvent(item)));
    }
    next = page["@odata.nextLink"];
    changes.token = page["@odata.deltaLink"] ?? null;
  }
  for (const item of occurrences) {
    yield* calendarValue(check);
    const masterId = item.seriesMasterId;
    if (!masterId) continue;
    if (!masters.has(masterId))
      masters.set(
        masterId,
        yield* fetchEvent(accountId, masterId, check).pipe(
          Effect.catchTag("ProviderNotFound", () => Effect.succeed(null)),
        ),
      );
    yield* calendarValue(check);
    const master = masters.get(masterId);
    if (master)
      changes.events.push(
        yield* calendarValue(() => toEvent({ ...master, webLink: undefined, ...item })),
      );
    else changes.removed.push(item.id);
  }
  return changes;
});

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
const decodeSubscription = S.decodeUnknownOption(S.fromJsonString(subscription));

const readSubscription = (accountId: string) =>
  Effect.map(state.getKv(subscriptionKey(accountId)), (saved) =>
    Option.getOrNull(decodeSubscription(saved)),
  );
const subscriptionAnswer = S.Struct({ id: S.String });

export const watchEvents = Effect.fnUntraced(function* (
  accountId: string,
  _calendarIds: string[],
  target: CalendarPushTarget,
  assertActive?: () => void,
): Effect.fn.Return<boolean, CalendarFailure | CalendarStorageFailure> {
  const { owner, check } = yield* calendarValue(() => beginCalendarWatch(accountId, assertActive));
  const current = yield* readSubscription(accountId);
  if (
    current?.notificationUrl === target.notificationUrl &&
    current.expiration - (yield* Clock.currentTimeMillis) > RENEW_BEFORE_MS
  )
    return true;
  const expiration = (yield* Clock.currentTimeMillis) + LIFETIME_MS;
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
      yield* calendarValue(check);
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
        yield* calendarValue(check);
        if (!created)
          return yield* Effect.fail(
            new OperationFailed({ message: "Missing Outlook subscription id." }),
          );
        id = created;
      }
      yield* state.setKv(
        subscriptionKey(accountId),
        JSON.stringify({
          ...(current?.id === id ? current : {}),
          id,
          notificationUrl: target.notificationUrl,
          expiration,
        } satisfies Subscription),
      );
    }).pipe(
      Effect.onError(() => (created ? endSubscription(owner, created) : Effect.void)),
      Effect.uninterruptible,
    ),
  );
  if (Result.isFailure(saved)) {
    const err = saved.failure;

    yield* calendarValue(check);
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
  yield* calendarValue(check);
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
): Effect.fn.Return<void, CalendarFailure | CalendarStorageFailure> {
  const { owner, check } = yield* calendarValue(() => beginCalendarWatch(accountId, assertActive));
  const current = yield* readSubscription(accountId);
  yield* state.setKv(subscriptionKey(accountId), "");
  if (current) yield* endSubscription(owner, current.id, check);
});

export const getEvent = Effect.fnUntraced(function* (
  accountId: string,
  eventId: string,
): Effect.fn.Return<CalendarEvent, CalendarFailure> {
  const event = yield* fetchEvent(accountId, eventId);
  return yield* calendarValue(() => toEvent(event));
});

export const createEvent = Effect.fnUntraced(function* (
  accountId: string,
  input: EventInput,
  _notify: boolean,
  calendarId?: string,
): Effect.fn.Return<CalendarEvent, CalendarFailure> {
  const owner = mailboxSession(accountId);
  const body = yield* calendarValue(() => apiBody(input));
  const path = calendarId ? `/me/calendars/${encodeURIComponent(calendarId)}/events` : "/me/events";
  const create = calendarGraph(eventAnswer, accountId, path, {
    method: "POST",
    body,
    ...eventWrite,
  });
  const event = yield* create.pipe(
    Effect.catchTag("ProviderRefused", (error) => {
      if (error.status !== 400 || !body.isOnlineMeeting) return Effect.fail(error);
      return Effect.gen(function* () {
        yield* calendarValue(owner.assertActive);
        delete body.isOnlineMeeting;
        delete body.onlineMeetingProvider;
        return yield* create;
      });
    }),
  );
  yield* calendarValue(owner.assertActive);
  return yield* calendarValue(() => toEvent(event));
});

export const updateEvent = Effect.fnUntraced(function* (
  accountId: string,
  eventId: string,
  patch: EventInput,
  _notify: boolean,
): Effect.fn.Return<CalendarEvent, CalendarFailure> {
  const owner = mailboxSession(accountId);
  const current = patch.start || patch.end ? yield* fetchEvent(accountId, eventId) : undefined;
  yield* calendarValue(owner.assertActive);
  yield* writeGraph(accountId, eventPath(eventId), {
    method: "PATCH",
    body: yield* calendarValue(() => apiBody(patch, current)),
  });
  yield* calendarValue(owner.assertActive);
  return yield* getEvent(accountId, eventId);
});

export const deleteEvent = Effect.fnUntraced(function* (
  accountId: string,
  eventId: string,
  notify: boolean,
): Effect.fn.Return<void, CalendarFailure> {
  const owner = mailboxSession(accountId);
  const remove = Effect.gen(function* () {
    const event = yield* fetchEvent(accountId, eventId);
    yield* calendarValue(owner.assertActive);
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
): Effect.fn.Return<CalendarEvent, CalendarFailure> {
  const owner = mailboxSession(accountId);
  const before = yield* fetchEvent(accountId, eventId);
  yield* calendarValue(owner.assertActive);
  const target = options.allEvents && before.seriesMasterId ? before.seriesMasterId : eventId;
  yield* answer(accountId, target, response, options.comment);
  yield* calendarValue(owner.assertActive);
  return yield* getEvent(accountId, eventId).pipe(
    Effect.catchTag("ProviderNotFound", () =>
      calendarValue(() => ({ ...toEvent(before), response })),
    ),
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
  time?.dateTime ? utcTime(time.dateTime).toISOString() : "";

export const schedule = Effect.fnUntraced(function* (
  accountId: string,
  emails: string[],
  range: { from: string; to: string },
): Effect.fn.Return<Record<string, BusyBlock[] | null>, CalendarFailure> {
  const at = (iso: string) => ({
    dateTime: new Date(iso).toISOString().slice(0, 19),
    timeZone: "UTC",
  });
  const data = yield* calendarGraph(scheduleAnswer, accountId, "/me/calendar/getSchedule", {
    method: "POST",
    body: yield* calendarValue(() => ({
      schedules: emails,
      startTime: at(range.from),
      endTime: at(range.to),
    })),
  });
  const byEmail = new Map((data.value ?? []).map((s) => [s.scheduleId.toLowerCase(), s]));
  return yield* calendarValue(() =>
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
