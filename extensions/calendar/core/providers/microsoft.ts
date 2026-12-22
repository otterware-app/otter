/**
 * The mailbox's Outlook calendar (its default one), through Graph:
 * invitations answered in place (the organizer is told), and its events for
 * the agents' tools. Times come back in UTC (`Prefer: outlook.timezone`); a
 * sign-in that may not use the calendar gets NoCalendarAccess, and
 * services/calendar-invites.ts replies by email instead.
 */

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
import { findMeetingLink } from "@otter/contracts";
import { wallClock } from "./wall-clock.ts";
import { logger } from "@otter/runtime/logger";
import { mailboxSession, type MailboxSession } from "@otter/runtime/connections/session";
import { beginCalendarWatch, calendarGuard } from "./calendar-watch.ts";
import * as state from "@otter/runtime/connections/state";
import {
  GraphError,
  graph,
  isNotFound,
  isUnresolvedNotificationUrl,
  type GraphInit,
  type Page,
} from "@otter/runtime/connections/graph";

const UTC = 'outlook.timezone="UTC"';

async function calendarGraph<T>(accountId: string, path: string, init: GraphInit = {}) {
  try {
    return await graph<T>(accountId, path, { ...init, prefer: [UTC, ...(init.prefer ?? [])] });
  } catch (err) {
    // Only a sign-in without calendar access; not a suspended account or the like.
    if (
      err instanceof GraphError &&
      err.status === 403 &&
      /AccessDenied|Authorization_RequestDenied|scope|privilege/i.test(`${err.code} ${err.message}`)
    ) {
      throw new NoCalendarAccess(err.message);
    }
    throw err;
  }
}

type ApiTime = { dateTime: string; timeZone?: string };
type ApiAttendee = {
  emailAddress?: { address?: string; name?: string };
  status?: { response?: string };
};

type ApiEvent = {
  id: string;
  subject?: string;
  bodyPreview?: string;
  start?: ApiTime;
  end?: ApiTime;
  isAllDay?: boolean;
  isCancelled?: boolean;
  isOrganizer?: boolean;
  showAs?: string;
  location?: { displayName?: string };
  organizer?: { emailAddress?: { address?: string; name?: string } };
  attendees?: ApiAttendee[];
  responseStatus?: { response?: string };
  onlineMeeting?: { joinUrl?: string } | null;
  onlineMeetingUrl?: string | null;
  webLink?: string;
  type?: string;
  seriesMasterId?: string | null;
  isReminderOn?: boolean;
  reminderMinutesBeforeStart?: number;
};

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

async function lookup(accountId: string, uid: string): Promise<ApiEvent | null> {
  const filter = encodeURIComponent(`iCalUId eq '${uid.replace(/'/g, "''")}'`);
  const found = await calendarGraph<{ value?: ApiEvent[] }>(
    accountId,
    `/me/events?$filter=${filter}&$select=${EVENT_FIELDS}&$top=1`,
  );
  return found.value?.[0] ?? null;
}

export async function findEvent(
  accountId: string,
  uid: string,
): Promise<{ response: RsvpResponse | "needsAction"; htmlLink: string | null } | null> {
  const found = await lookup(accountId, uid);
  if (!found) return null;
  return { response: asResponse(found.responseStatus?.response), htmlLink: found.webLink ?? null };
}

async function answer(
  accountId: string,
  eventId: string,
  response: RsvpResponse,
  comment?: string,
) {
  await calendarGraph(accountId, `${eventPath(eventId)}/${ACTION[response]}`, {
    method: "POST",
    body: { sendResponse: true, ...(comment ? { comment } : {}) },
  });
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
  await answer(accountId, found.id, response);
  return true;
}

function isoTime(time: ApiTime | undefined, allDay: boolean): string {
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

async function fetchEvent(
  accountId: string,
  eventId: string,
  assertActive?: () => void,
): Promise<ApiEvent> {
  return calendarGraph<ApiEvent>(accountId, `${eventPath(eventId)}?$select=${EVENT_FIELDS}`, {
    assertActive,
  });
}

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

type ApiCalendar = {
  id: string;
  name?: string;
  hexColor?: string;
  color?: string;
  isDefaultCalendar?: boolean;
  canEdit?: boolean;
  owner?: { address?: string };
  allowedOnlineMeetingProviders?: string[];
};

export async function listCalendars(
  accountId: string,
  assertActive?: () => void,
): Promise<CalendarInfo[]> {
  const check = calendarGuard(accountId, assertActive);
  const items: ApiCalendar[] = [];
  let next: string | undefined =
    "/me/calendars?$select=id,name,hexColor,color,isDefaultCalendar,canEdit,owner,allowedOnlineMeetingProviders&$top=100";
  while (next) {
    check();
    const page: Page<ApiCalendar> = await calendarGraph<Page<ApiCalendar>>(accountId, next, {
      assertActive: check,
    });
    check();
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
}

export async function listEvents(
  accountId: string,
  range: { from: string; to: string; query?: string; limit: number; calendarId?: string },
): Promise<CalendarEvent[]> {
  const params = new URLSearchParams({
    startDateTime: new Date(range.from).toISOString(),
    endDateTime: new Date(range.to).toISOString(),
    $orderby: "start/dateTime",
    $select: EVENT_FIELDS,
    // calendarView can't search: look through more, then keep the matches.
    $top: String(range.query ? Math.max(range.limit, 250) : range.limit),
  });
  const data = await calendarGraph<{ value?: ApiEvent[] }>(
    accountId,
    `${range.calendarId ? `/me/calendars/${encodeURIComponent(range.calendarId)}` : "/me"}/calendarView?${params.toString()}`,
  );
  const query = range.query?.toLowerCase();
  return (data.value ?? [])
    .filter(
      (e) =>
        !query ||
        [e.subject, e.location?.displayName, e.bodyPreview].some((text) =>
          text?.toLowerCase().includes(query),
        ),
    )
    .slice(0, range.limit)
    .map(toEvent);
}

type DeltaEvent = ApiEvent & { "@removed"?: unknown };

/** The calendar view's delta: the token is its deltaLink, which keeps the range. */
export async function syncEvents(
  accountId: string,
  calendarId: string,
  request: { from: string; to: string; token: string | null },
  assertActive?: () => void,
): Promise<CalendarChanges> {
  const check = calendarGuard(accountId, assertActive);
  const params = new URLSearchParams({
    startDateTime: new Date(request.from).toISOString(),
    endDateTime: new Date(request.to).toISOString(),
  });
  let next: string | undefined =
    request.token ?? `/me/calendars/${encodeURIComponent(calendarId)}/calendarView/delta?${params}`;
  const changes: CalendarChanges = { events: [], removed: [], token: null };
  const masters = new Map<string, ApiEvent | null>();
  const occurrences: DeltaEvent[] = [];
  while (next) {
    check();
    let page: Page<DeltaEvent>;
    try {
      page = await calendarGraph<Page<DeltaEvent>>(accountId, next, {
        prefer: ["odata.maxpagesize=1000"],
        assertActive: check,
      });
    } catch (err) {
      check();
      // An old delta is gone (410); one Graph can't read any more is "badly formed" (400).
      if (request.token && err instanceof GraphError && (err.status === 410 || err.status === 400))
        throw new CalendarSyncExpired(err.message);
      throw err;
    }
    check();
    for (const item of page.value ?? []) {
      if (item["@removed"] || item.isCancelled) changes.removed.push(item.id);
      else if (item.type === "seriesMaster") masters.set(item.id, item);
      // The delta gives a series' plain occurrences only their times: the rest is the series'.
      else if (item.type === "occurrence" && item.subject === undefined) occurrences.push(item);
      else changes.events.push(toEvent(item));
    }
    next = page["@odata.nextLink"];
    changes.token = page["@odata.deltaLink"] ?? null;
  }
  for (const item of occurrences) {
    check();
    const masterId = item.seriesMasterId;
    if (!masterId) continue;
    if (!masters.has(masterId))
      masters.set(
        masterId,
        await fetchEvent(accountId, masterId, check).catch((err) => {
          if (isNotFound(err)) return null;
          throw err;
        }),
      );
    check();
    const master = masters.get(masterId);
    if (master) changes.events.push(toEvent({ ...master, webLink: undefined, ...item }));
    else changes.removed.push(item.id);
  }
  return changes;
}

/**
 * One Graph subscription to the mailbox's events, every calendar's, as mail's
 * (`watch.ts`): to the relay's calendar address, renewed a day before it lapses.
 */
type Subscription = { id: string; notificationUrl: string; expiration: number };

const LIFETIME_MS = 70 * 60 * 60_000;
const RENEW_BEFORE_MS = 24 * 60 * 60_000;
const subscriptionKey = (accountId: string) => `outlookCalendarSubscription:${accountId}`;

function readSubscription(accountId: string): Subscription | null {
  try {
    return JSON.parse(state.getKv(subscriptionKey(accountId)) || "null") as Subscription | null;
  } catch {
    return null;
  }
}

export async function watchEvents(
  accountId: string,
  _calendarIds: string[],
  target: CalendarPushTarget,
  assertActive?: () => void,
): Promise<boolean> {
  const { owner, check } = beginCalendarWatch(accountId, assertActive);
  const current = readSubscription(accountId);
  if (
    current?.notificationUrl === target.notificationUrl &&
    current.expiration - Date.now() > RENEW_BEFORE_MS
  )
    return true;
  const expiration = Date.now() + LIFETIME_MS;
  const expirationDateTime = new Date(expiration).toISOString();
  let created: string | undefined;
  try {
    let id: string | undefined;
    if (current?.notificationUrl === target.notificationUrl) {
      try {
        await graph(accountId, `/subscriptions/${encodeURIComponent(current.id)}`, {
          method: "PATCH",
          body: { expirationDateTime },
          assertActive: check,
        });
        id = current.id;
      } catch (err) {
        if (!isNotFound(err)) throw err;
      }
    }
    check();
    if (!id) {
      created = (
        await graph<{ id: string }>(accountId, "/subscriptions", {
          method: "POST",
          assertActive: check,
          body: {
            changeType: "created,updated,deleted",
            notificationUrl: target.notificationUrl,
            resource: "me/events",
            expirationDateTime,
            clientState: target.token,
          },
        })
      ).id;
      check();
      if (!created) throw new Error("Missing Outlook subscription id.");
      id = created;
    }
    state.setKv(
      subscriptionKey(accountId),
      JSON.stringify({
        id,
        notificationUrl: target.notificationUrl,
        expiration,
      } satisfies Subscription),
    );
  } catch (err) {
    if (created) await endSubscription(owner, created);
    check();
    if (isUnresolvedNotificationUrl(err))
      logger.warn("calendar-watch", "Outlook couldn't reach the relay; polling the calendar", {
        accountId,
        error: String(err),
      });
    else logger.failure("calendar-watch", `Couldn't watch ${accountId}'s calendar`, err);
    return false;
  }
  if (current && created && current.id !== created) await endSubscription(owner, current.id, check);
  check();
  return true;
}

async function endSubscription(
  owner: MailboxSession,
  id: string,
  assertActive = owner.assertActive,
) {
  if (!owner.current()) return;
  await graph(owner.accountId, `/subscriptions/${encodeURIComponent(id)}`, {
    method: "DELETE",
    assertActive,
  }).catch(() => {});
}

export async function stopWatchingEvents(
  accountId: string,
  assertActive?: () => void,
): Promise<void> {
  const { owner, check } = beginCalendarWatch(accountId, assertActive);
  const current = readSubscription(accountId);
  state.setKv(subscriptionKey(accountId), "");
  if (current) await endSubscription(owner, current.id, check);
}

export async function getEvent(accountId: string, eventId: string): Promise<CalendarEvent> {
  return toEvent(await fetchEvent(accountId, eventId));
}

export async function createEvent(
  accountId: string,
  input: EventInput,
  _notify: boolean,
  calendarId?: string,
): Promise<CalendarEvent> {
  const owner = mailboxSession(accountId);
  const body = apiBody(input);
  const path = calendarId ? `/me/calendars/${encodeURIComponent(calendarId)}/events` : "/me/events";
  try {
    return toEvent(await calendarGraph<ApiEvent>(accountId, path, { method: "POST", body }));
  } catch (err) {
    // Personal accounts can't make Teams meetings: the event without one.
    if (!(err instanceof GraphError) || err.status !== 400 || !body.isOnlineMeeting) throw err;
    owner.assertActive();
    delete body.isOnlineMeeting;
    delete body.onlineMeetingProvider;
    return toEvent(await calendarGraph<ApiEvent>(accountId, path, { method: "POST", body }));
  }
}

export async function updateEvent(
  accountId: string,
  eventId: string,
  patch: EventInput,
  _notify: boolean,
): Promise<CalendarEvent> {
  const owner = mailboxSession(accountId);
  const current = patch.start || patch.end ? await fetchEvent(accountId, eventId) : undefined;
  owner.assertActive();
  await calendarGraph(accountId, eventPath(eventId), {
    method: "PATCH",
    body: apiBody(patch, current),
  });
  owner.assertActive();
  return getEvent(accountId, eventId);
}

export async function deleteEvent(
  accountId: string,
  eventId: string,
  notify: boolean,
): Promise<void> {
  const owner = mailboxSession(accountId);
  try {
    const event = await fetchEvent(accountId, eventId);
    owner.assertActive();
    if (notify && event.isOrganizer && (event.attendees?.length ?? 0) > 0) {
      await calendarGraph(accountId, `${eventPath(eventId)}/cancel`, {
        method: "POST",
        body: { comment: "" },
      });
      return;
    }
    await calendarGraph(accountId, eventPath(eventId), { method: "DELETE" });
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
}

export async function respondToEvent(
  accountId: string,
  eventId: string,
  response: RsvpResponse,
  _calendarId?: string,
  options: RespondOptions = {},
): Promise<CalendarEvent> {
  const owner = mailboxSession(accountId);
  const before = await fetchEvent(accountId, eventId);
  owner.assertActive();
  const target = options.allEvents && before.seriesMasterId ? before.seriesMasterId : eventId;
  await answer(accountId, target, response, options.comment);
  owner.assertActive();
  try {
    return await getEvent(accountId, eventId);
  } catch (err) {
    // Declining takes the invitation off the calendar: answered, and gone.
    if (!isNotFound(err)) throw err;
    return { ...toEvent(before), response };
  }
}

type ScheduleItem = {
  status?: string;
  subject?: string;
  isPrivate?: boolean;
  start?: ApiTime;
  end?: ApiTime;
};

const utc = (time: ApiTime | undefined) =>
  time?.dateTime ? new Date(`${time.dateTime.replace(/Z$/, "")}Z`).toISOString() : "";

export async function schedule(
  accountId: string,
  emails: string[],
  range: { from: string; to: string },
): Promise<Record<string, BusyBlock[] | null>> {
  const at = (iso: string) => ({
    dateTime: new Date(iso).toISOString().slice(0, 19),
    timeZone: "UTC",
  });
  const data = await calendarGraph<{
    value?: { scheduleId: string; scheduleItems?: ScheduleItem[]; error?: unknown }[];
  }>(accountId, "/me/calendar/getSchedule", {
    method: "POST",
    body: { schedules: emails, startTime: at(range.from), endTime: at(range.to) },
  });
  const byEmail = new Map((data.value ?? []).map((s) => [s.scheduleId.toLowerCase(), s]));
  return Object.fromEntries(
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
  );
}
