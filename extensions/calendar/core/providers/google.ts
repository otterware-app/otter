/**
 * Google Calendar: the calendars on the user's list and their events (invitations,
 * RSVP in place with sendUpdates=all, creating and editing on any calendar the user
 * can edit), and teammates' busy times. The sign-in asks for calendar.events,
 * calendar.calendarlist.readonly and calendar.freebusy (contracts' google.ts).
 * Sign-ins without them get NoCalendarAccess: the list falls back to the primary
 * calendar and invitations are answered by email.
 */

import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { z } from "zod";
import { attempt, evaluate } from "@otter/runtime/effects";
import { findMeetingLink } from "@otter/contracts";
import { wallClock } from "./wall-clock.ts";
import { logger } from "@otter/runtime/logger";
import { platform } from "@otter/runtime/platform";

import { mailboxSession, type MailboxSession } from "@otter/runtime/connections/session";
import { beginCalendarWatch, calendarGuard } from "./calendar-watch.ts";
import * as state from "@otter/runtime/connections/state";
import {
  CalendarSyncExpired,
  NoCalendarAccess,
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

type Init = { method?: string; body?: string; assertActive?: () => void };
const askCalendar = Effect.fnUntraced(function* <A>(
  answer: z.ZodType<A>,
  accountId: string,
  path: string,
  init: Init = {},
): Effect.fn.Return<A, Error | NoCalendarAccess | CalendarSyncExpired> {
  const { assertActive, ...request } = init;
  const owner = mailboxSession(accountId);
  const check = evaluate(calendarGuard(accountId, assertActive));
  const { google } = platform();
  for (let refreshed = false; ; refreshed = true) {
    yield* check;
    const token = yield* attempt(() => google.getAccessToken(accountId));
    yield* check;
    const response = yield* attempt((signal) =>
      fetch(path.startsWith("https://") ? path : CALENDAR + path, {
        ...request,
        signal,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      }),
    );
    if (!response.ok) yield* check;
    if (response.status === 401 && !refreshed) {
      if (response.body) yield* attempt(() => response.body!.cancel());
      yield* check;
      yield* attempt(() => google.getAccessToken(accountId, { forceRefresh: true }));
      continue;
    }
    if (response.status === 410 && (init.method ?? "GET") === "GET")
      return yield* Effect.fail(new CalendarSyncExpired());
    const auth = response.status === 403 || response.status === 401;
    const read = attempt(() => response.text());
    const text = yield* auth ? read.pipe(Effect.orElseSucceed(() => "")) : read;
    if (
      auth &&
      /insufficient|scope|PERMISSION_DENIED|accessNotConfigured|has not been used/i.test(text)
    )
      return yield* Effect.fail(new NoCalendarAccess(text.slice(0, 200)));
    if (!response.ok)
      return yield* Effect.fail(
        new Error(`Calendar API error: ${response.status} ${text.slice(0, 200)}`),
      );
    yield* evaluate(owner.assertActive);
    return yield* evaluate(() => answer.parse(text ? JSON.parse(text) : {}));
  }
});

const str = z.string().optional().catch(undefined);
const flag = z.boolean().optional().catch(undefined);
const time = z.object({ date: str, dateTime: str, timeZone: str });
type ApiTime = z.infer<typeof time>;
const attendee = z.looseObject({
  email: z.string(),
  displayName: str,
  self: flag,
  responseStatus: str,
});
type ApiAttendee = z.infer<typeof attendee>;
const reminder = z.looseObject({ method: str, minutes: z.number().optional().catch(undefined) });
type ApiReminder = z.infer<typeof reminder>;
const eventAnswer = z.object({
  id: z.string(),
  status: str,
  htmlLink: str,
  summary: str,
  description: str,
  location: str,
  start: time.nullish(),
  end: time.nullish(),
  organizer: z.object({ email: str }).nullish(),
  attendees: z.array(attendee).nullish(),
  hangoutLink: str,
  conferenceData: z
    .object({ entryPoints: z.array(z.object({ entryPointType: str, uri: str })).nullish() })
    .nullish(),
  recurringEventId: str,
  recurrence: z.array(z.string()).nullish(),
  reminders: z.object({ useDefault: flag, overrides: z.array(reminder).nullish() }).nullish(),
});
type ApiEvent = z.infer<typeof eventAnswer>;
const eventPage = z.object({
  items: z.array(eventAnswer).nullish(),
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
): Effect.fn.Return<ApiEvent | null, Error | NoCalendarAccess> {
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
  Error | NoCalendarAccess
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
): Effect.fn.Return<ApiEvent, Error | NoCalendarAccess> {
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
    { method: "PATCH", body: JSON.stringify({ attendees }) },
  );
});

export const respond = Effect.fnUntraced(function* (
  accountId: string,
  uid: string,
  response: RsvpResponse,
): Effect.fn.Return<boolean, Error | NoCalendarAccess> {
  const owner = mailboxSession(accountId);
  const found = yield* lookup(accountId, uid);
  yield* evaluate(owner.assertActive);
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
  if (Number.isNaN(time.getTime())) throw new Error(`Not a date-time: ${value}`);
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
    // Without an end it keeps its length (new events: an hour, or the day).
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
): Effect.fn.Return<ApiEvent, Error | NoCalendarAccess> {
  return yield* askCalendar(
    eventAnswer,
    accountId,
    `${on(calendarId)}/events/${encodeURIComponent(eventId)}`,
  );
});

const calendarAnswer = z.object({
  id: z.string(),
  summary: str,
  summaryOverride: str,
  backgroundColor: str,
  primary: flag,
  accessRole: str,
  selected: flag,
  hidden: flag,
  conferenceProperties: z
    .object({ allowedConferenceSolutionTypes: z.array(z.string()).nullish() })
    .nullish(),
  defaultReminders: z.array(reminder).nullish(),
});
type ApiCalendar = z.infer<typeof calendarAnswer>;
const calendarPage = z.object({ items: z.array(calendarAnswer).nullish(), nextPageToken: str });

export const listCalendars = Effect.fnUntraced(function* (
  accountId: string,
  assertActive?: () => void,
): Effect.fn.Return<CalendarInfo[], Error | NoCalendarAccess> {
  const check = calendarGuard(accountId, assertActive);
  const items: ApiCalendar[] = [];
  let pageToken: string | undefined;
  do {
    yield* evaluate(check);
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
    yield* evaluate(check);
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
): Effect.fn.Return<CalendarEvent[], Error | NoCalendarAccess> {
  const params = yield* evaluate(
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
): Effect.fn.Return<CalendarChanges, Error | NoCalendarAccess | CalendarSyncExpired> {
  const check = calendarGuard(accountId, assertActive);
  const changes: CalendarChanges = { events: [], removed: [], token: null };
  let pageToken: string | undefined;
  do {
    yield* evaluate(check);
    // A sync token goes alone: Google refuses it with a range.
    const params = new URLSearchParams({ singleEvents: "true", maxResults: "2500" });
    if (request.token) params.set("syncToken", request.token);
    else {
      params.set("timeMin", yield* evaluate(() => new Date(request.from).toISOString()));
      params.set("timeMax", yield* evaluate(() => new Date(request.to).toISOString()));
    }
    if (pageToken) params.set("pageToken", pageToken);
    const data = yield* askCalendar(eventPage, accountId, `${on(calendarId)}/events?${params}`, {
      assertActive: check,
    });
    yield* evaluate(check);
    for (const item of data.items ?? []) {
      if (item.status === "cancelled") changes.removed.push(item.id);
      else changes.events.push(toEvent(accountId, item));
    }
    pageToken = data.nextPageToken;
    changes.token = data.nextSyncToken ?? null;
  } while (pageToken);
  return changes;
});

/** Google's push channels on an account's calendars, by calendar; no `id`: refused, tried again a day later. */
const channelAnswer = z.looseObject({
  id: z.string(),
  resourceId: z.string(),
  address: z.string(),
  expiration: z.number(),
});
type Channel = z.infer<typeof channelAnswer>;
const CHANNEL_TTL_S = 7 * 24 * 60 * 60;
const RENEW_BEFORE_MS = 24 * 60 * 60_000;
const channelsKey = (accountId: string) => `googleCalendarChannels:${accountId}`;

function readChannels(accountId: string): Record<string, Channel> {
  try {
    const records = z
      .record(z.string(), z.unknown())
      .parse(JSON.parse(state.getKv(channelsKey(accountId)) || "{}"));
    const channels: Record<string, Channel> = {};
    for (const [key, value] of Object.entries(records)) {
      const channel = channelAnswer.safeParse(value);
      if (channel.success) channels[key] = channel.data;
    }
    return channels;
  } catch {
    return {};
  }
}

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
        yield* askCalendar(z.unknown(), owner.accountId, `${API}/channels/stop`, {
          method: "POST",
          body: JSON.stringify({ id, resourceId }),
          assertActive,
        }).pipe(Effect.ignore);
      }),
    { concurrency: 4, discard: true },
  );
});

export const watchEvents = Effect.fnUntraced(function* (
  accountId: string,
  calendarIds: string[],
  target: CalendarPushTarget,
  assertActive?: () => void,
): Effect.fn.Return<boolean, Error | NoCalendarAccess> {
  const { owner, check } = yield* evaluate(() => beginCalendarWatch(accountId, assertActive));
  const channels = readChannels(accountId);
  const created: Channel[] = [];
  const retired: Channel[] = [];
  for (const [calendarId, channel] of Object.entries(channels)) {
    if (calendarIds.includes(calendarId)) continue;
    delete channels[calendarId];
    retired.push(channel);
  }
  yield* Effect.gen(function* () {
    for (const calendarId of calendarIds) {
      yield* evaluate(check);
      const current = channels[calendarId];
      if (
        current?.address === target.notificationUrl &&
        current.expiration - Date.now() > RENEW_BEFORE_MS
      )
        continue;
      if (current) retired.push(current);
      const result = yield* Effect.result(
        askCalendar(
          z.object({ id: z.string(), resourceId: z.string(), expiration: str }),
          accountId,
          `${on(calendarId)}/events/watch`,
          {
            method: "POST",
            assertActive: check,
            body: JSON.stringify({
              id: crypto.randomUUID(),
              type: "web_hook",
              address: target.notificationUrl,
              token: target.token,
              params: { ttl: String(CHANNEL_TTL_S) },
            }),
          },
        ),
      );
      if (Result.isSuccess(result) && result.success.id && result.success.resourceId) {
        const made = result.success;
        const channel = {
          id: made.id,
          resourceId: made.resourceId,
          address: target.notificationUrl,
          expiration: Number(made.expiration) || Date.now() + CHANNEL_TTL_S * 1000,
        };
        created.push(channel);
        channels[calendarId] = channel;
      } else {
        const err = Result.isFailure(result)
          ? result.failure
          : new Error("Missing calendar channel id.");
        yield* evaluate(check);
        // Some calendars take no channel (holidays, birthdays): they're polled.
        channels[calendarId] = {
          id: "",
          resourceId: "",
          address: target.notificationUrl,
          expiration: Date.now() + 2 * RENEW_BEFORE_MS,
        };
        logger.info("calendar-watch", "Polling a calendar Google won't watch", {
          accountId,
          error: String(err).slice(0, 200),
        });
      }
    }
    yield* evaluate(check);
    yield* evaluate(() => state.setKv(channelsKey(accountId), JSON.stringify(channels)));
  }).pipe(
    Effect.onError(() => stopChannels(owner, created)),
    Effect.uninterruptible,
  );
  yield* stopChannels(owner, retired, check);
  yield* evaluate(check);
  return Object.values(channels).some((channel) => !!channel.id);
});

export const stopWatchingEvents = Effect.fnUntraced(function* (
  accountId: string,
  assertActive?: () => void,
): Effect.fn.Return<void, Error | NoCalendarAccess> {
  const { owner, check } = yield* evaluate(() => beginCalendarWatch(accountId, assertActive));
  const channels = readChannels(accountId);
  yield* evaluate(() => state.setKv(channelsKey(accountId), ""));
  yield* stopChannels(owner, Object.values(channels), check);
});

export const getEvent = Effect.fnUntraced(function* (
  accountId: string,
  eventId: string,
  calendarId?: string,
): Effect.fn.Return<CalendarEvent, Error | NoCalendarAccess> {
  return toEvent(accountId, yield* fetchEvent(accountId, eventId, calendarId));
});

export const createEvent = Effect.fnUntraced(function* (
  accountId: string,
  input: EventInput,
  notify: boolean,
  calendarId?: string,
): Effect.fn.Return<CalendarEvent, Error | NoCalendarAccess> {
  const created = yield* askCalendar(
    eventAnswer,
    accountId,
    `${on(calendarId)}/events?${updates(notify)}&conferenceDataVersion=1`,
    { method: "POST", body: yield* evaluate(() => JSON.stringify(apiBody(input))) },
  );
  return toEvent(accountId, created);
});

export const updateEvent = Effect.fnUntraced(function* (
  accountId: string,
  eventId: string,
  patch: EventInput,
  notify: boolean,
  calendarId?: string,
): Effect.fn.Return<CalendarEvent, Error | NoCalendarAccess> {
  const owner = mailboxSession(accountId);
  const current =
    patch.start || patch.end || patch.reminders
      ? yield* fetchEvent(accountId, eventId, calendarId)
      : undefined;
  yield* evaluate(owner.assertActive);
  const others = patch.reminders ? yield* emailReminders(accountId, current!, calendarId) : [];
  yield* evaluate(owner.assertActive);
  const updated = yield* askCalendar(
    eventAnswer,
    accountId,
    `${on(calendarId)}/events/${encodeURIComponent(eventId)}?${updates(notify)}&conferenceDataVersion=1`,
    {
      method: "PATCH",
      body: yield* evaluate(() => JSON.stringify(apiBody(patch, current, others))),
    },
  );
  return toEvent(accountId, updated);
});

/** The event's email reminders, its own or its calendar's: setting its pop-ups keeps them. */
const emailReminders = Effect.fnUntraced(function* (
  accountId: string,
  event: ApiEvent,
  calendarId?: string,
): Effect.fn.Return<ApiReminder[], Error | NoCalendarAccess> {
  const emails = (reminders: ApiReminder[] | null | undefined) =>
    (reminders ?? []).filter((r) => r.method !== "popup");
  if (event.reminders?.useDefault === false) return emails(event.reminders.overrides);
  const listed = yield* askCalendar(
    calendarAnswer.pick({ defaultReminders: true }),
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
): Effect.fn.Return<void, Error | NoCalendarAccess> {
  yield* askCalendar(
    z.unknown(),
    accountId,
    `${on(calendarId)}/events/${encodeURIComponent(eventId)}?${updates(notify)}`,
    { method: "DELETE" },
  );
});

export const respondToEvent = Effect.fnUntraced(function* (
  accountId: string,
  eventId: string,
  response: RsvpResponse,
  calendarId?: string,
  options: RespondOptions = {},
): Effect.fn.Return<CalendarEvent, Error | NoCalendarAccess> {
  const owner = mailboxSession(accountId);
  const event = yield* fetchEvent(accountId, eventId, calendarId);
  yield* evaluate(owner.assertActive);
  if (options.allEvents && event.recurringEventId) {
    const series = yield* fetchEvent(accountId, event.recurringEventId, calendarId);
    yield* evaluate(owner.assertActive);
    yield* setResponse(accountId, series, response, calendarId, options.comment);
    yield* evaluate(owner.assertActive);
    return yield* getEvent(accountId, eventId, calendarId);
  }
  return toEvent(
    accountId,
    yield* setResponse(accountId, event, response, calendarId, options.comment),
  );
});

export const schedule = Effect.fnUntraced(function* (
  accountId: string,
  emails: string[],
  range: { from: string; to: string },
): Effect.fn.Return<Record<string, BusyBlock[] | null>, Error | NoCalendarAccess> {
  const data = yield* askCalendar(
    z.object({
      calendars: z
        .record(
          z.string(),
          z.object({
            busy: z.array(z.object({ start: z.string(), end: z.string() })).nullish(),
            errors: z.array(z.unknown()).nullish(),
          }),
        )
        .nullish(),
    }),
    accountId,
    `${API}/freeBusy`,
    {
      method: "POST",
      body: JSON.stringify({
        timeMin: yield* evaluate(() => new Date(range.from).toISOString()),
        timeMax: yield* evaluate(() => new Date(range.to).toISOString()),
        items: emails.map((id) => ({ id })),
      }),
    },
  );
  return Object.fromEntries(
    emails.map((email) => {
      const found = data.calendars?.[email];
      if (!found || found.errors?.length) return [email, null];
      return [email, (found.busy ?? []).map((b) => ({ start: b.start, end: b.end, title: null }))];
    }),
  );
});
