/**
 * Google Calendar: the calendars on the user's list and their events (invitations,
 * RSVP in place with sendUpdates=all, creating and editing on any calendar the user
 * can edit), and teammates' busy times. The sign-in asks for calendar.events,
 * calendar.calendarlist.readonly and calendar.freebusy (contracts' google.ts).
 * Sign-ins without them get NoCalendarAccess: the list falls back to the primary
 * calendar and invitations are answered by email.
 */

import { findMeetingLink } from "@otter/contracts";
import { wallClock } from "../wall-clock.ts";
import { logger } from "../../../runtime/logger.ts";
import { platform } from "../../../runtime/platform.ts";
import { mapPool } from "../../../runtime/pool.ts";
import { mailboxSession, type MailboxSession } from "../../session.ts";
import { beginCalendarWatch, calendarGuard } from "../calendar-watch.ts";
import * as mailStore from "../../storage/mail-store.ts";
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
} from "../provider.ts";

const API = "https://www.googleapis.com/calendar/v3";
const CALENDAR = `${API}/calendars/primary`;
const on = (calendarId = "primary") => `${API}/calendars/${encodeURIComponent(calendarId)}`;

async function calendarFetch(
  accountId: string,
  path: string,
  init: {
    method?: string;
    body?: string;
    headers?: Record<string, string>;
    assertActive?: () => void;
  } = {},
  tokenRefreshed = false,
): Promise<unknown> {
  const { assertActive, ...request } = init;
  const owner = mailboxSession(accountId);
  const check = calendarGuard(accountId, assertActive);
  check();
  const { google } = platform();
  const token = await google.getAccessToken(accountId);
  check();
  const response = await fetch(path.startsWith("https://") ? path : `${CALENDAR}${path}`, {
    ...request,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...init.headers,
    },
  });
  if (!response.ok) check();
  if (response.status === 401 && !tokenRefreshed) {
    await response.body?.cancel();
    check();
    await google.getAccessToken(accountId, { forceRefresh: true });
    check();
    return calendarFetch(accountId, path, init, true);
  }
  if (response.status === 403 || response.status === 401) {
    const body = await response.text().catch(() => "");
    if (/insufficient|scope|PERMISSION_DENIED|accessNotConfigured|has not been used/i.test(body))
      throw new NoCalendarAccess(body.slice(0, 200));
    throw new Error(`Calendar API error: ${response.status} ${body.slice(0, 200)}`);
  }
  // Only a sync token answers 410 to a list: it's too old.
  if (response.status === 410 && (init.method ?? "GET") === "GET") throw new CalendarSyncExpired();
  if (!response.ok)
    throw new Error(
      `Calendar API error: ${response.status} ${(await response.text()).slice(0, 200)}`,
    );
  const text = await response.text();
  owner.assertActive();
  return text ? JSON.parse(text) : {};
}

type ApiTime = { date?: string; dateTime?: string; timeZone?: string };

type ApiAttendee = {
  email: string;
  displayName?: string;
  self?: boolean;
  responseStatus?: string;
};

type ApiEvent = {
  id: string;
  status?: string;
  htmlLink?: string;
  summary?: string;
  description?: string;
  location?: string;
  start?: ApiTime;
  end?: ApiTime;
  organizer?: { email?: string; displayName?: string };
  attendees?: ApiAttendee[];
  hangoutLink?: string;
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] };
  recurringEventId?: string;
  recurrence?: string[];
  reminders?: { useDefault?: boolean; overrides?: ApiReminder[] };
};

/** Google also emails reminders; only its pop-ups are the app's to show. */
type ApiReminder = { method?: string; minutes?: number };

const popups = (reminders: ApiReminder[] | undefined) =>
  [
    ...new Set(
      (reminders ?? [])
        .filter((r) => r.method === "popup" && typeof r.minutes === "number")
        .map((r) => r.minutes!),
    ),
  ].sort((a, b) => a - b);

async function lookup(accountId: string, uid: string): Promise<ApiEvent | null> {
  const data = (await calendarFetch(
    accountId,
    `/events?iCalUID=${encodeURIComponent(uid)}&showDeleted=false&maxResults=1`,
  )) as { items?: ApiEvent[] };
  return data.items?.[0] ?? null;
}

const isSelf = (a: ApiAttendee, email: string) => a.self || a.email.toLowerCase() === email;

function asResponse(status: string | undefined): RsvpResponse | "needsAction" {
  return status === "accepted" || status === "declined" || status === "tentative"
    ? status
    : "needsAction";
}

function selfStatus(event: ApiEvent, email: string): RsvpResponse | "needsAction" {
  return asResponse(event.attendees?.find((a) => isSelf(a, email))?.responseStatus);
}

export async function findEvent(
  accountId: string,
  uid: string,
): Promise<{ response: RsvpResponse | "needsAction"; htmlLink: string | null } | null> {
  const found = await lookup(accountId, uid);
  if (!found) return null;
  return { response: selfStatus(found, accountId.toLowerCase()), htmlLink: found.htmlLink ?? null };
}

async function setResponse(
  accountId: string,
  event: ApiEvent,
  response: RsvpResponse,
  calendarId?: string,
  comment?: string,
): Promise<ApiEvent> {
  const email = accountId.toLowerCase();
  const note = comment ? { comment } : {};
  const attendees = (event.attendees ?? []).map((a) =>
    isSelf(a, email) ? { ...a, responseStatus: response, ...note } : a,
  );
  if (!attendees.some((a) => isSelf(a, email))) {
    attendees.push({ email, self: true, responseStatus: response, ...note });
  }
  return (await calendarFetch(
    accountId,
    `${on(calendarId)}/events/${encodeURIComponent(event.id)}?sendUpdates=all`,
    { method: "PATCH", body: JSON.stringify({ attendees }) },
  )) as ApiEvent;
}

export async function respond(
  accountId: string,
  uid: string,
  response: RsvpResponse,
): Promise<boolean> {
  const owner = mailboxSession(accountId);
  const found = await lookup(accountId, uid);
  owner.assertActive();
  if (!found) return false;
  await setResponse(accountId, found, response);
  return true;
}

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

async function fetchEvent(
  accountId: string,
  eventId: string,
  calendarId?: string,
): Promise<ApiEvent> {
  return (await calendarFetch(
    accountId,
    `${on(calendarId)}/events/${encodeURIComponent(eventId)}`,
  )) as ApiEvent;
}

type ApiCalendar = {
  id: string;
  summary?: string;
  summaryOverride?: string;
  backgroundColor?: string;
  primary?: boolean;
  accessRole?: string;
  selected?: boolean;
  hidden?: boolean;
  conferenceProperties?: { allowedConferenceSolutionTypes?: string[] };
  defaultReminders?: ApiReminder[];
};

export async function listCalendars(
  accountId: string,
  assertActive?: () => void,
): Promise<CalendarInfo[]> {
  const check = calendarGuard(accountId, assertActive);
  const items: ApiCalendar[] = [];
  let pageToken: string | undefined;
  do {
    check();
    const params = new URLSearchParams({ maxResults: "250" });
    if (pageToken) params.set("pageToken", pageToken);
    const data = (await calendarFetch(accountId, `${API}/users/me/calendarList?${params}`, {
      assertActive: check,
    })) as {
      items?: ApiCalendar[];
      nextPageToken?: string;
    };
    check();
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
}

export async function listEvents(
  accountId: string,
  range: { from: string; to: string; query?: string; limit: number; calendarId?: string },
): Promise<CalendarEvent[]> {
  const params = new URLSearchParams({
    timeMin: new Date(range.from).toISOString(),
    timeMax: new Date(range.to).toISOString(),
    singleEvents: "true",
    orderBy: "startTime",
    maxResults: String(range.limit),
  });
  if (range.query) params.set("q", range.query);
  const data = (await calendarFetch(accountId, `${on(range.calendarId)}/events?${params}`)) as {
    items?: ApiEvent[];
  };
  return (data.items ?? []).map((e) => toEvent(accountId, e));
}

export async function syncEvents(
  accountId: string,
  calendarId: string,
  request: { from: string; to: string; token: string | null },
  assertActive?: () => void,
): Promise<CalendarChanges> {
  const check = calendarGuard(accountId, assertActive);
  const changes: CalendarChanges = { events: [], removed: [], token: null };
  let pageToken: string | undefined;
  do {
    check();
    // A sync token goes alone: Google refuses it with a range.
    const params = new URLSearchParams({ singleEvents: "true", maxResults: "2500" });
    if (request.token) params.set("syncToken", request.token);
    else {
      params.set("timeMin", new Date(request.from).toISOString());
      params.set("timeMax", new Date(request.to).toISOString());
    }
    if (pageToken) params.set("pageToken", pageToken);
    const data = (await calendarFetch(accountId, `${on(calendarId)}/events?${params}`, {
      assertActive: check,
    })) as {
      items?: ApiEvent[];
      nextPageToken?: string;
      nextSyncToken?: string;
    };
    check();
    for (const item of data.items ?? []) {
      if (item.status === "cancelled") changes.removed.push(item.id);
      else changes.events.push(toEvent(accountId, item));
    }
    pageToken = data.nextPageToken;
    changes.token = data.nextSyncToken ?? null;
  } while (pageToken);
  return changes;
}

/** Google's push channels on an account's calendars, by calendar; no `id`: refused, tried again a day later. */
type Channel = { id: string; resourceId: string; address: string; expiration: number };

const CHANNEL_TTL_S = 7 * 24 * 60 * 60;
const RENEW_BEFORE_MS = 24 * 60 * 60_000;
const channelsKey = (accountId: string) => `googleCalendarChannels:${accountId}`;

function readChannels(accountId: string): Record<string, Channel> {
  try {
    return (JSON.parse(mailStore.getKv(channelsKey(accountId)) || "{}") ?? {}) as Record<
      string,
      Channel
    >;
  } catch {
    return {};
  }
}

async function stopChannels(
  owner: MailboxSession,
  channels: Channel[],
  assertActive = owner.assertActive,
) {
  if (!channels.length || !owner.current()) return;
  await mapPool(channels, 4, async ({ id, resourceId }) => {
    if (!id || !owner.current()) return;
    await calendarFetch(owner.accountId, `${API}/channels/stop`, {
      method: "POST",
      body: JSON.stringify({ id, resourceId }),
      assertActive,
    }).catch(() => {});
  });
}

export async function watchEvents(
  accountId: string,
  calendarIds: string[],
  target: CalendarPushTarget,
  assertActive?: () => void,
): Promise<boolean> {
  const { owner, check } = beginCalendarWatch(accountId, assertActive);
  const channels = readChannels(accountId);
  const created: Channel[] = [];
  const retired: Channel[] = [];
  for (const [calendarId, channel] of Object.entries(channels)) {
    if (calendarIds.includes(calendarId)) continue;
    delete channels[calendarId];
    retired.push(channel);
  }
  try {
    for (const calendarId of calendarIds) {
      check();
      const current = channels[calendarId];
      if (
        current?.address === target.notificationUrl &&
        current.expiration - Date.now() > RENEW_BEFORE_MS
      )
        continue;
      if (current) retired.push(current);
      try {
        const made = (await calendarFetch(accountId, `${on(calendarId)}/events/watch`, {
          method: "POST",
          assertActive: check,
          body: JSON.stringify({
            id: crypto.randomUUID(),
            type: "web_hook",
            address: target.notificationUrl,
            token: target.token,
            params: { ttl: String(CHANNEL_TTL_S) },
          }),
        })) as { id: string; resourceId: string; expiration?: string };
        if (!made.id || !made.resourceId) throw new Error("Missing calendar channel id.");
        const channel = {
          id: made.id,
          resourceId: made.resourceId,
          address: target.notificationUrl,
          expiration: Number(made.expiration) || Date.now() + CHANNEL_TTL_S * 1000,
        };
        created.push(channel);
        channels[calendarId] = channel;
      } catch (err) {
        check();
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
    check();
    mailStore.setKv(channelsKey(accountId), JSON.stringify(channels));
  } catch (error) {
    await stopChannels(owner, created);
    throw error;
  }
  await stopChannels(owner, retired, check);
  check();
  return Object.values(channels).some((channel) => !!channel.id);
}

export async function stopWatchingEvents(
  accountId: string,
  assertActive?: () => void,
): Promise<void> {
  const { owner, check } = beginCalendarWatch(accountId, assertActive);
  const channels = readChannels(accountId);
  mailStore.setKv(channelsKey(accountId), "");
  await stopChannels(owner, Object.values(channels), check);
}

export async function getEvent(
  accountId: string,
  eventId: string,
  calendarId?: string,
): Promise<CalendarEvent> {
  return toEvent(accountId, await fetchEvent(accountId, eventId, calendarId));
}

export async function createEvent(
  accountId: string,
  input: EventInput,
  notify: boolean,
  calendarId?: string,
): Promise<CalendarEvent> {
  const created = (await calendarFetch(
    accountId,
    `${on(calendarId)}/events?${updates(notify)}&conferenceDataVersion=1`,
    { method: "POST", body: JSON.stringify(apiBody(input)) },
  )) as ApiEvent;
  return toEvent(accountId, created);
}

export async function updateEvent(
  accountId: string,
  eventId: string,
  patch: EventInput,
  notify: boolean,
  calendarId?: string,
): Promise<CalendarEvent> {
  const owner = mailboxSession(accountId);
  const current =
    patch.start || patch.end || patch.reminders
      ? await fetchEvent(accountId, eventId, calendarId)
      : undefined;
  owner.assertActive();
  const others = patch.reminders ? await emailReminders(accountId, current!, calendarId) : [];
  owner.assertActive();
  const updated = (await calendarFetch(
    accountId,
    `${on(calendarId)}/events/${encodeURIComponent(eventId)}?${updates(notify)}&conferenceDataVersion=1`,
    { method: "PATCH", body: JSON.stringify(apiBody(patch, current, others)) },
  )) as ApiEvent;
  return toEvent(accountId, updated);
}

/** The event's email reminders, its own or its calendar's: setting its pop-ups keeps them. */
async function emailReminders(
  accountId: string,
  event: ApiEvent,
  calendarId?: string,
): Promise<ApiReminder[]> {
  const emails = (reminders: ApiReminder[] | undefined) =>
    (reminders ?? []).filter((r) => r.method !== "popup");
  if (event.reminders?.useDefault === false) return emails(event.reminders.overrides);
  const listed = (await calendarFetch(
    accountId,
    `${API}/users/me/calendarList/${encodeURIComponent(calendarId ?? "primary")}`,
  ).catch((error: unknown) => {
    // A sign-in that can't read the calendar list: no defaults to keep.
    if (error instanceof NoCalendarAccess) return {};
    throw error;
  })) as ApiCalendar;
  return emails(listed.defaultReminders);
}

export async function deleteEvent(
  accountId: string,
  eventId: string,
  notify: boolean,
  calendarId?: string,
): Promise<void> {
  await calendarFetch(
    accountId,
    `${on(calendarId)}/events/${encodeURIComponent(eventId)}?${updates(notify)}`,
    { method: "DELETE" },
  );
}

export async function respondToEvent(
  accountId: string,
  eventId: string,
  response: RsvpResponse,
  calendarId?: string,
  options: RespondOptions = {},
): Promise<CalendarEvent> {
  const owner = mailboxSession(accountId);
  const event = await fetchEvent(accountId, eventId, calendarId);
  owner.assertActive();
  if (options.allEvents && event.recurringEventId) {
    const series = await fetchEvent(accountId, event.recurringEventId, calendarId);
    owner.assertActive();
    await setResponse(accountId, series, response, calendarId, options.comment);
    owner.assertActive();
    return getEvent(accountId, eventId, calendarId);
  }
  return toEvent(
    accountId,
    await setResponse(accountId, event, response, calendarId, options.comment),
  );
}

export async function schedule(
  accountId: string,
  emails: string[],
  range: { from: string; to: string },
): Promise<Record<string, BusyBlock[] | null>> {
  const data = (await calendarFetch(accountId, `${API}/freeBusy`, {
    method: "POST",
    body: JSON.stringify({
      timeMin: new Date(range.from).toISOString(),
      timeMax: new Date(range.to).toISOString(),
      items: emails.map((id) => ({ id })),
    }),
  })) as {
    calendars?: Record<string, { busy?: { start: string; end: string }[]; errors?: unknown[] }>;
  };
  return Object.fromEntries(
    emails.map((email) => {
      const found = data.calendars?.[email];
      if (!found || found.errors?.length) return [email, null];
      return [email, (found.busy ?? []).map((b) => ({ start: b.start, end: b.end, title: null }))];
    }),
  );
}
