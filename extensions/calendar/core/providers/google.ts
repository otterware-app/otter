import * as Clock from "effect/Clock";
import { HttpBody, HttpClient, HttpClientRequest, type HttpMethod } from "effect/http";
import { httpClient, httpCause } from "@otter/runtime/http";
import { Google } from "@otter/runtime/services";
import { OperationFailed } from "@otter/contracts/failures";
import { recordKey } from "@otter/contracts/formats";
import * as Option from "effect/Option";
import * as Struct from "effect/Struct";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import {
  connectionFailure,
  providerRefusal,
  providerFailure,
  retryAt,
  ProviderSignedOut,
} from "@otter/runtime/connections/provider-failure";
import { SIGNED_OUT_MESSAGE } from "@otter/runtime/identity/google";
import { findMeetingLink } from "@otter/contracts";
import { wallClock } from "./wall-clock.ts";
import { logger } from "@otter/runtime/logger";

import { mailboxSession, type MailboxSession } from "@otter/runtime/connections/session";
import { beginCalendarWatch, calendarGuard } from "./calendar-watch.ts";
import * as state from "@otter/runtime/connections/state";
import {
  CalendarSyncExpired,
  CalendarWriteUncertain,
  NoCalendarAccess,
  type CalendarFailure,
  type CalendarStorageFailure,
  calendarValue,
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

const API = "https://www.googleapis.com/calendar/v3";
const CALENDAR = `${API}/calendars/primary`;
const on = (calendarId = "primary") => `${API}/calendars/${encodeURIComponent(calendarId)}`;

const tokenFailure = (error: Error) =>
  error.message.includes(SIGNED_OUT_MESSAGE)
    ? new ProviderSignedOut({ message: error.message })
    : providerFailure(error);

const calendarClient = Effect.map(httpClient, (client) =>
  client.pipe(
    HttpClient.mapRequest((request) =>
      request.url.startsWith("https://")
        ? request
        : HttpClientRequest.prependUrl(request, CALENDAR),
    ),
    HttpClient.withScope,
  ),
);
type Init = {
  write?: boolean;
  method?: HttpMethod.HttpMethod;
  body?: string;
  assertActive?: () => void;
};
const askCalendar = Effect.fnUntraced(function* <A>(
  answer: S.ConstraintDecoder<A>,
  accountId: string,
  path: string,
  init: Init = {},
): Effect.fn.Return<A, CalendarFailure> {
  const { assertActive, write, method = "GET", body } = init;
  const lostAnswer = (cause: Error) =>
    write
      ? new CalendarWriteUncertain({ message: cause.message, cause })
      : connectionFailure(cause);
  const owner = mailboxSession(accountId);
  const check = calendarValue(calendarGuard(accountId, assertActive));
  const google = yield* Google;
  const client = yield* calendarClient;
  for (let refreshed = false; ; refreshed = true) {
    yield* check;
    const token = yield* google.getAccessToken(accountId).pipe(Effect.mapError(tokenFailure));
    yield* check;
    const request = HttpClientRequest.make(method)(path, {
      body:
        body === undefined ? undefined : HttpBody.raw(body, { contentType: "application/json" }),
    }).pipe(HttpClientRequest.bearerToken(token));
    const { status, text, headers } = yield* Effect.gen(function* () {
      const response = yield* client
        .execute(request)
        .pipe(Effect.mapError((error) => lostAnswer(httpCause(error))));
      const { status, headers } = response;
      if (status < 200 || status >= 300) yield* check;
      if (status === 401 && !refreshed) return { status, headers, text: "" };
      const read = response.text.pipe(Effect.mapError((error) => lostAnswer(httpCause(error))));
      const text = yield* status === 403 || status === 401
        ? read.pipe(Effect.orElseSucceed(() => ""))
        : read;
      return { status, headers, text };
    }).pipe(Effect.scoped);
    if (status === 401 && !refreshed) {
      yield* check;
      yield* google
        .getAccessToken(accountId, { forceRefresh: true })
        .pipe(Effect.mapError(tokenFailure));
      continue;
    }
    const auth = status === 403 || status === 401;
    if (
      auth &&
      /insufficient|scope|PERMISSION_DENIED|accessNotConfigured|has not been used/i.test(text)
    )
      return yield* Effect.fail(new NoCalendarAccess({ message: text.slice(0, 200) }));
    if (status < 200 || status >= 300) {
      const message = `Calendar API error: ${status} ${text.slice(0, 200)}`;
      const refusal = providerRefusal(
        status,
        message,
        retryAt(headers["retry-after"] ?? null, yield* Clock.currentTimeMillis),
      );
      if (write && (status === 408 || status >= 500))
        return yield* new CalendarWriteUncertain({ message, cause: refusal });
      return yield* Effect.fail(refusal);
    }
    yield* calendarValue(owner.assertActive);
    return yield* S.decodeUnknownEffect(S.fromJsonString(answer))(text || "{}").pipe(
      Effect.mapError(
        (error) => new OperationFailed({ message: error.message, reason: "unreadable_answer" }),
      ),
    );
  }
});

const str = S.optional(S.String).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
const flag = S.optional(S.Boolean).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
const time = S.Struct({ date: str, dateTime: str, timeZone: str });
type ApiTime = typeof time.Type;
const attendee = S.StructWithRest(
  S.Struct({
    email: S.String,
    displayName: str,
    self: flag,
    responseStatus: str,
  }),
  [S.Record(recordKey, S.Unknown)],
);
type ApiAttendee = typeof attendee.Type;
const reminder = S.StructWithRest(
  S.Struct({
    method: str,
    minutes: S.optional(S.Finite).pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
    ),
  }),
  [S.Record(recordKey, S.Unknown)],
);
type ApiReminder = typeof reminder.Type;
const eventAnswer = S.Struct({
  id: S.String,
  status: str,
  htmlLink: str,
  summary: str,
  description: str,
  location: str,
  start: S.optional(S.NullOr(time)),
  end: S.optional(S.NullOr(time)),
  organizer: S.optional(S.NullOr(S.Struct({ email: str }))),
  attendees: S.optional(S.NullOr(S.mutable(S.Array(attendee)))),
  hangoutLink: str,
  conferenceData: S.optional(
    S.NullOr(
      S.Struct({
        entryPoints: S.optional(
          S.NullOr(S.mutable(S.Array(S.Struct({ entryPointType: str, uri: str })))),
        ),
      }),
    ),
  ),
  recurringEventId: str,
  recurrence: S.optional(S.NullOr(S.mutable(S.Array(S.String)))),
  reminders: S.optional(
    S.NullOr(
      S.Struct({ useDefault: flag, overrides: S.optional(S.NullOr(S.mutable(S.Array(reminder)))) }),
    ),
  ),
});
type ApiEvent = typeof eventAnswer.Type;
const eventPage = S.Struct({
  items: S.optional(S.NullOr(S.mutable(S.Array(eventAnswer)))),
  nextPageToken: str,
  nextSyncToken: str,
});

const popups = (reminders: ApiReminder[] | null | undefined) =>
  [
    ...new Set(
      (reminders ?? [])
        .filter((r) => r.method === "popup" && typeof r.minutes === "number")
        .map((r) => r.minutes!),
    ),
  ].sort((a, b) => a - b);

const lookup = Effect.fnUntraced(function* (
  accountId: string,
  uid: string,
): Effect.fn.Return<ApiEvent | null, CalendarFailure> {
  const data = yield* askCalendar(
    eventPage,
    accountId,
    `/events?iCalUID=${encodeURIComponent(uid)}&showDeleted=false&maxResults=1`,
  );
  return data.items?.[0] ?? null;
});

const isSelf = (a: ApiAttendee, email: string) => a.self || a.email.toLowerCase() === email;

function asResponse(status: string | undefined): RsvpResponse | "needsAction" {
  return status === "accepted" || status === "declined" || status === "tentative"
    ? status
    : "needsAction";
}

function selfStatus(event: ApiEvent, email: string): RsvpResponse | "needsAction" {
  return asResponse(event.attendees?.find((a) => isSelf(a, email))?.responseStatus);
}

export const findEvent = Effect.fnUntraced(function* (
  accountId: string,
  uid: string,
): Effect.fn.Return<
  { response: RsvpResponse | "needsAction"; htmlLink: string | null } | null,
  CalendarFailure
> {
  const found = yield* lookup(accountId, uid);
  if (!found) return null;
  return { response: selfStatus(found, accountId.toLowerCase()), htmlLink: found.htmlLink ?? null };
});

const setResponse = Effect.fnUntraced(function* (
  accountId: string,
  event: ApiEvent,
  response: RsvpResponse,
  calendarId?: string,
  comment?: string,
): Effect.fn.Return<ApiEvent, CalendarFailure> {
  const email = accountId.toLowerCase();
  const note = comment ? { comment } : {};
  const attendees = (event.attendees ?? []).map((a) =>
    isSelf(a, email) ? { ...a, responseStatus: response, ...note } : a,
  );
  if (!attendees.some((a) => isSelf(a, email))) {
    attendees.push({ email, self: true, responseStatus: response, ...note });
  }
  return yield* askCalendar(
    eventAnswer,
    accountId,
    `${on(calendarId)}/events/${encodeURIComponent(event.id)}?sendUpdates=all`,
    { write: true, method: "PATCH", body: JSON.stringify({ attendees }) },
  );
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
  yield* setResponse(accountId, found, response);
  return true;
});

function toEvent(accountId: string, e: ApiEvent): CalendarEvent {
  const email = accountId.toLowerCase();
  const attendees = e.attendees ?? [];
  const video = e.conferenceData?.entryPoints?.find((p) => p.entryPointType === "video")?.uri;
  return {
    id: e.id,
    title: e.summary ?? "(no title)",
    start: e.start?.dateTime ?? e.start?.date ?? "",
    end: e.end?.dateTime ?? e.end?.date ?? "",
    allDay: Boolean(e.start?.date),
    location: e.location ?? null,
    description: e.description ?? null,
    status: e.status === "tentative" || e.status === "cancelled" ? e.status : "confirmed",
    organizer: e.organizer?.email ?? null,
    attendees: attendees.map((a) => ({
      email: a.email,
      ...(a.displayName ? { name: a.displayName } : {}),
      response: asResponse(a.responseStatus),
    })),
    response: attendees.some((a) => isSelf(a, email)) ? selfStatus(e, email) : null,
    meetingLink: video ?? e.hangoutLink ?? findMeetingLink(e.location, e.description),
    htmlLink: e.htmlLink ?? null,
    recurring: Boolean(e.recurringEventId || e.recurrence),
    seriesId: e.recurringEventId ?? (e.recurrence ? e.id : null),
    reminders: e.reminders?.useDefault === false ? popups(e.reminders.overrides) : null,
  };
}

const BYDAY = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

function repeatRule(repeat: Repeat, start: string, timeZone: string): string {
  const day = wallClock(start, timeZone);
  switch (repeat) {
    case "daily":
      return "RRULE:FREQ=DAILY";
    case "weekdays":
      return "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR";
    case "weekly":
      return `RRULE:FREQ=WEEKLY;BYDAY=${BYDAY[day.weekday]}`;
    case "monthly":
      return `RRULE:FREQ=MONTHLY;BYMONTHDAY=${day.day}`;
    case "yearly":
      return "RRULE:FREQ=YEARLY";
  }
}

const DAY_MS = 86_400_000;

function apiTime(value: string, allDay: boolean, timeZone: string): ApiTime {
  if (allDay) return { date: value.slice(0, 10) };
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) throw new RangeError(`Not a date-time: ${value}`);
  return { dateTime: time.toISOString(), timeZone };
}

function duration(event: ApiEvent | undefined): number {
  const start = event?.start?.dateTime ?? event?.start?.date;
  const end = event?.end?.dateTime ?? event?.end?.date;
  const ms = start && end ? Date.parse(end) - Date.parse(start) : NaN;
  return ms > 0 ? ms : event?.start?.date ? DAY_MS : 3_600_000;
}

function apiBody(
  input: EventInput,
  current?: ApiEvent,
  otherReminders: ApiReminder[] = [],
): Record<string, unknown> {
  const allDay = input.allDay ?? Boolean(current?.start?.date);
  const timeZone = input.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const body: Record<string, unknown> = {};
  if (input.title !== undefined) body.summary = input.title;
  if (input.location !== undefined) body.location = input.location;
  if (input.description !== undefined) body.description = input.description;
  if (input.attendees !== undefined) body.attendees = input.attendees.map((email) => ({ email }));
  if (input.repeat && input.start)
    body.recurrence = [repeatRule(input.repeat, input.start, timeZone)];
  if (input.start !== undefined) {
    body.start = apiTime(input.start, allDay, timeZone);
    const length = current ? duration(current) : allDay ? DAY_MS : 3_600_000;
    const end =
      input.end ??
      (allDay
        ? new Date(Date.parse(`${input.start.slice(0, 10)}T00:00:00Z`) + length)
            .toISOString()
            .slice(0, 10)
        : new Date(new Date(input.start).getTime() + length).toISOString());
    body.end = apiTime(end, allDay, timeZone);
  } else if (input.end !== undefined) {
    body.end = apiTime(input.end, allDay, timeZone);
  }
  if (input.videoCall) {
    body.conferenceData = {
      createRequest: {
        requestId: crypto.randomUUID(),
        conferenceSolutionKey: { type: "hangoutsMeet" },
      },
    };
  } else if (input.videoCall === false) {
    body.conferenceData = null;
  }
  if (input.reminders !== undefined)
    body.reminders = {
      useDefault: false,
      overrides: [
        ...input.reminders.map((minutes) => ({ method: "popup", minutes })),
        ...otherReminders,
      ],
    };
  return body;
}

const updates = (notify: boolean) => `sendUpdates=${notify ? "all" : "none"}`;

const fetchEvent = Effect.fnUntraced(function* (
  accountId: string,
  eventId: string,
  calendarId?: string,
): Effect.fn.Return<ApiEvent, CalendarFailure> {
  return yield* askCalendar(
    eventAnswer,
    accountId,
    `${on(calendarId)}/events/${encodeURIComponent(eventId)}`,
  );
});

const calendarAnswer = S.Struct({
  id: S.String,
  summary: str,
  summaryOverride: str,
  backgroundColor: str,
  primary: flag,
  accessRole: str,
  selected: flag,
  hidden: flag,
  conferenceProperties: S.optional(
    S.NullOr(
      S.Struct({
        allowedConferenceSolutionTypes: S.optional(S.NullOr(S.mutable(S.Array(S.String)))),
      }),
    ),
  ),
  defaultReminders: S.optional(S.NullOr(S.mutable(S.Array(reminder)))),
});
type ApiCalendar = typeof calendarAnswer.Type;
const calendarPage = S.Struct({
  items: S.optional(S.NullOr(S.mutable(S.Array(calendarAnswer)))),
  nextPageToken: str,
});

export const listCalendars = Effect.fnUntraced(function* (
  accountId: string,
  assertActive?: () => void,
): Effect.fn.Return<CalendarInfo[], CalendarFailure> {
  const check = calendarGuard(accountId, assertActive);
  const items: ApiCalendar[] = [];
  let pageToken: string | undefined;
  do {
    yield* calendarValue(check);
    const params = new URLSearchParams({ maxResults: "250" });
    if (pageToken) params.set("pageToken", pageToken);
    const data = yield* askCalendar(
      calendarPage,
      accountId,
      `${API}/users/me/calendarList?${params}`,
      {
        assertActive: check,
      },
    );
    yield* calendarValue(check);
    items.push(...(data.items ?? []));
    pageToken = data.nextPageToken;
  } while (pageToken);
  return items
    .filter((c) => !c.hidden)
    .map((c) => ({
      id: c.primary ? "primary" : c.id,
      name: c.summaryOverride || c.summary || c.id,
      color: c.backgroundColor ?? null,
      primary: Boolean(c.primary),
      writable: c.accessRole === "owner" || c.accessRole === "writer",
      hiddenByDefault: c.selected === false,
      owned: Boolean(c.primary) || c.accessRole === "owner",
      meetings: c.conferenceProperties?.allowedConferenceSolutionTypes?.includes("hangoutsMeet")
        ? ("googleMeet" as const)
        : null,
      reminders: popups(c.defaultReminders),
      reminderLimit: 5,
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
        timeMin: new Date(range.from).toISOString(),
        timeMax: new Date(range.to).toISOString(),
        singleEvents: "true",
        orderBy: "startTime",
        maxResults: String(range.limit),
      }),
  );
  if (range.query) params.set("q", range.query);
  const data = yield* askCalendar(eventPage, accountId, `${on(range.calendarId)}/events?${params}`);
  return (data.items ?? []).map((e) => toEvent(accountId, e));
});

export const syncEvents = Effect.fnUntraced(function* (
  accountId: string,
  calendarId: string,
  request: { from: string; to: string; token: string | null },
  assertActive?: () => void,
): Effect.fn.Return<CalendarChanges, CalendarFailure | CalendarSyncExpired> {
  const check = calendarGuard(accountId, assertActive);
  const changes: CalendarChanges = { events: [], removed: [], token: null };
  let pageToken: string | undefined;
  do {
    yield* calendarValue(check);
    // A sync token goes alone: Google refuses it with a range.
    const params = new URLSearchParams({ singleEvents: "true", maxResults: "2500" });
    if (request.token) params.set("syncToken", request.token);
    else {
      params.set("timeMin", yield* calendarValue(() => new Date(request.from).toISOString()));
      params.set("timeMax", yield* calendarValue(() => new Date(request.to).toISOString()));
    }
    if (pageToken) params.set("pageToken", pageToken);
    const data = yield* askCalendar(eventPage, accountId, `${on(calendarId)}/events?${params}`, {
      assertActive: check,
    }).pipe(
      Effect.catchTag("ProviderRefused", (error) =>
        Effect.fail(request.token && error.status === 410 ? new CalendarSyncExpired() : error),
      ),
    );
    yield* calendarValue(check);
    for (const item of data.items ?? []) {
      if (item.status === "cancelled") changes.removed.push(item.id);
      else changes.events.push(toEvent(accountId, item));
    }
    pageToken = data.nextPageToken;
    changes.token = data.nextSyncToken ?? null;
  } while (pageToken);
  return changes;
});

const channelAnswer = S.StructWithRest(
  S.Struct({
    id: S.String,
    resourceId: S.String,
    address: S.String,
    expiration: S.Finite,
  }),
  [S.Record(recordKey, S.Unknown)],
);
type Channel = typeof channelAnswer.Type;
const CHANNEL_TTL_S = 7 * 24 * 60 * 60;
const RENEW_BEFORE_MS = 24 * 60 * 60_000;
const channelsKey = (accountId: string) => `googleCalendarChannels:${accountId}`;
const readChannelAnswer = S.decodeUnknownResult(channelAnswer);

const decodeChannels = S.decodeUnknownOption(S.fromJsonString(S.Record(recordKey, S.Unknown)));

const readChannels = Effect.fnUntraced(function* (accountId: string) {
  const saved = yield* state.getKv(channelsKey(accountId));
  const channels: Record<string, Channel> = {};
  for (const [key, value] of Object.entries(Option.getOrElse(decodeChannels(saved), () => ({})))) {
    const channel = readChannelAnswer(value);
    if (Result.isSuccess(channel)) channels[key] = channel.success;
  }
  return channels;
});

const stopChannels = Effect.fnUntraced(function* (
  owner: MailboxSession,
  channels: Channel[],
  assertActive = owner.assertActive,
) {
  if (!channels.length || !owner.current()) return;
  yield* Effect.forEach(
    channels,
    ({ id, resourceId }) =>
      Effect.gen(function* () {
        if (!id || !owner.current()) return;
        yield* askCalendar(S.Unknown, owner.accountId, `${API}/channels/stop`, {
          method: "POST",
          body: JSON.stringify({ id, resourceId }),
          assertActive,
        }).pipe(Effect.ignore);
      }),
    { concurrency: 4, discard: true },
  );
});
const watchAnswer = S.Struct({ id: S.String, resourceId: S.String, expiration: str });

export const watchEvents = Effect.fnUntraced(function* (
  accountId: string,
  calendarIds: string[],
  target: CalendarPushTarget,
  assertActive?: () => void,
): Effect.fn.Return<boolean, CalendarFailure | CalendarStorageFailure> {
  const { owner, check } = yield* calendarValue(() => beginCalendarWatch(accountId, assertActive));
  const channels = yield* readChannels(accountId);
  const created: Channel[] = [];
  const retired: Channel[] = [];
  for (const [calendarId, channel] of Object.entries(channels)) {
    if (calendarIds.includes(calendarId)) continue;
    delete channels[calendarId];
    retired.push(channel);
  }
  yield* Effect.gen(function* () {
    for (const calendarId of calendarIds) {
      yield* calendarValue(check);
      const current = channels[calendarId];
      if (
        current?.address === target.notificationUrl &&
        current.expiration - (yield* Clock.currentTimeMillis) > RENEW_BEFORE_MS
      )
        continue;
      if (current) retired.push(current);
      const result = yield* Effect.result(
        askCalendar(watchAnswer, accountId, `${on(calendarId)}/events/watch`, {
          method: "POST",
          assertActive: check,
          body: JSON.stringify({
            id: crypto.randomUUID(),
            type: "web_hook",
            address: target.notificationUrl,
            token: target.token,
            params: { ttl: String(CHANNEL_TTL_S) },
          }),
        }),
      );
      if (Result.isSuccess(result) && result.success.id && result.success.resourceId) {
        const made = result.success;
        const channel = {
          id: made.id,
          resourceId: made.resourceId,
          address: target.notificationUrl,
          expiration:
            Number(made.expiration) || (yield* Clock.currentTimeMillis) + CHANNEL_TTL_S * 1000,
        };
        created.push(channel);
        channels[calendarId] = channel;
      } else {
        const err = Result.isFailure(result)
          ? result.failure
          : new Error("Missing calendar channel id.");
        yield* calendarValue(check);
        channels[calendarId] = {
          id: "",
          resourceId: "",
          address: target.notificationUrl,
          expiration: (yield* Clock.currentTimeMillis) + 2 * RENEW_BEFORE_MS,
        };
        logger.info("calendar-watch", "Polling a calendar Google won't watch", {
          accountId,
          error: String(err).slice(0, 200),
        });
      }
    }
    yield* calendarValue(check);
    yield* state.setKv(channelsKey(accountId), JSON.stringify(channels));
  }).pipe(
    Effect.onError(() => stopChannels(owner, created)),
    Effect.uninterruptible,
  );
  yield* stopChannels(owner, retired, check);
  yield* calendarValue(check);
  return Object.values(channels).some((channel) => !!channel.id);
});

export const stopWatchingEvents = Effect.fnUntraced(function* (
  accountId: string,
  assertActive?: () => void,
): Effect.fn.Return<void, CalendarFailure | CalendarStorageFailure> {
  const { owner, check } = yield* calendarValue(() => beginCalendarWatch(accountId, assertActive));
  const channels = yield* readChannels(accountId);
  yield* state.setKv(channelsKey(accountId), "");
  yield* stopChannels(owner, Object.values(channels), check);
});

export const getEvent = Effect.fnUntraced(function* (
  accountId: string,
  eventId: string,
  calendarId?: string,
): Effect.fn.Return<CalendarEvent, CalendarFailure> {
  return toEvent(accountId, yield* fetchEvent(accountId, eventId, calendarId));
});

export const createEvent = Effect.fnUntraced(function* (
  accountId: string,
  input: EventInput,
  notify: boolean,
  calendarId?: string,
): Effect.fn.Return<CalendarEvent, CalendarFailure> {
  const created = yield* askCalendar(
    eventAnswer,
    accountId,
    `${on(calendarId)}/events?${updates(notify)}&conferenceDataVersion=1`,
    {
      write: true,
      method: "POST",
      body: yield* calendarValue(() => JSON.stringify(apiBody(input))),
    },
  );
  return toEvent(accountId, created);
});

export const updateEvent = Effect.fnUntraced(function* (
  accountId: string,
  eventId: string,
  patch: EventInput,
  notify: boolean,
  calendarId?: string,
): Effect.fn.Return<CalendarEvent, CalendarFailure> {
  const owner = mailboxSession(accountId);
  const current =
    patch.start || patch.end || patch.reminders
      ? yield* fetchEvent(accountId, eventId, calendarId)
      : undefined;
  yield* calendarValue(owner.assertActive);
  const others = patch.reminders ? yield* emailReminders(accountId, current!, calendarId) : [];
  yield* calendarValue(owner.assertActive);
  const updated = yield* askCalendar(
    eventAnswer,
    accountId,
    `${on(calendarId)}/events/${encodeURIComponent(eventId)}?${updates(notify)}&conferenceDataVersion=1`,
    {
      write: true,
      method: "PATCH",
      body: yield* calendarValue(() => JSON.stringify(apiBody(patch, current, others))),
    },
  );
  return toEvent(accountId, updated);
});
const reminderAnswer = calendarAnswer.mapFields(Struct.pick(["defaultReminders"]));

const emailReminders = Effect.fnUntraced(function* (
  accountId: string,
  event: ApiEvent,
  calendarId?: string,
): Effect.fn.Return<ApiReminder[], CalendarFailure> {
  const emails = (reminders: ApiReminder[] | null | undefined) =>
    (reminders ?? []).filter((r) => r.method !== "popup");
  if (event.reminders?.useDefault === false) return emails(event.reminders.overrides);
  const listed = yield* askCalendar(
    reminderAnswer,
    accountId,
    `${API}/users/me/calendarList/${encodeURIComponent(calendarId ?? "primary")}`,
  ).pipe(Effect.catchTag("NoCalendarAccess", () => Effect.succeed({ defaultReminders: [] })));
  return emails(listed.defaultReminders);
});

export const deleteEvent = Effect.fnUntraced(function* (
  accountId: string,
  eventId: string,
  notify: boolean,
  calendarId?: string,
): Effect.fn.Return<void, CalendarFailure> {
  yield* askCalendar(
    S.Unknown,
    accountId,
    `${on(calendarId)}/events/${encodeURIComponent(eventId)}?${updates(notify)}`,
    { write: true, method: "DELETE" },
  );
});

export const respondToEvent = Effect.fnUntraced(function* (
  accountId: string,
  eventId: string,
  response: RsvpResponse,
  calendarId?: string,
  options: RespondOptions = {},
): Effect.fn.Return<CalendarEvent, CalendarFailure> {
  const owner = mailboxSession(accountId);
  const event = yield* fetchEvent(accountId, eventId, calendarId);
  yield* calendarValue(owner.assertActive);
  if (options.allEvents && event.recurringEventId) {
    const series = yield* fetchEvent(accountId, event.recurringEventId, calendarId);
    yield* calendarValue(owner.assertActive);
    yield* setResponse(accountId, series, response, calendarId, options.comment);
    yield* calendarValue(owner.assertActive);
    return yield* getEvent(accountId, eventId, calendarId);
  }
  return toEvent(
    accountId,
    yield* setResponse(accountId, event, response, calendarId, options.comment),
  );
});
const busyAnswer = S.Struct({
  calendars: S.optional(
    S.NullOr(
      S.Record(
        recordKey,
        S.Struct({
          busy: S.optional(
            S.NullOr(S.mutable(S.Array(S.Struct({ start: S.String, end: S.String })))),
          ),
          errors: S.optional(S.NullOr(S.mutable(S.Array(S.Unknown)))),
        }),
      ),
    ),
  ),
});

export const schedule = Effect.fnUntraced(function* (
  accountId: string,
  emails: string[],
  range: { from: string; to: string },
): Effect.fn.Return<Record<string, BusyBlock[] | null>, CalendarFailure> {
  const data = yield* askCalendar(busyAnswer, accountId, `${API}/freeBusy`, {
    method: "POST",
    body: JSON.stringify({
      timeMin: yield* calendarValue(() => new Date(range.from).toISOString()),
      timeMax: yield* calendarValue(() => new Date(range.to).toISOString()),
      items: emails.map((id) => ({ id })),
    }),
  });
  return Object.fromEntries(
    emails.map((email) => {
      const found = data.calendars?.[email];
      if (!found || found.errors?.length) return [email, null];
      return [email, (found.busy ?? []).map((b) => ({ start: b.start, end: b.end, title: null }))];
    }),
  );
});
