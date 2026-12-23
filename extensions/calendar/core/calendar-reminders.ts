import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import type * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import { undisturbed } from "@otter/runtime/sql-client";
import { onShutdown, periodic, subscribe, supervised } from "@otter/runtime/background";
import { accountDataId, captureAccount } from "@otter/runtime/account-copy";
import { captureBackend } from "@otter/runtime/scope";
import { mailboxSession } from "@otter/runtime/connections/session";
import { calendarRuntime, calendarSession, clearReminders } from "./session.ts";
import { logger } from "@otter/runtime/logger";
import { Notifications } from "@otter/runtime/services";
import * as Clock from "effect/Clock";
import { calendarProvider } from "./providers/index.ts";
import type { UpcomingEvent } from "@otter/contracts";
import type { CalendarEvent } from "./providers/provider.ts";
import type { MailAccount } from "@otter/contracts/mail-model";
import { accountLabel, listAccounts } from "@otter/runtime/connections/account-store";
import * as calendarStore from "./calendar-store.ts";
import { isUserExtensionEnabled } from "@otter/runtime/modules";
import { manifest } from "../manifest.ts";
import { onCalendarChanged, turnedOffCalendars } from "./calendar-sync.ts";

import {
  readUiPreferences,
  onUiPreferencesChanged,
  type UiPreferences,
} from "@otter/runtime/preferences/preferences";
import { readSettings, onSettingsChanged } from "@otter/runtime/preferences/settings-store";

const CHECK_MS = 5 * 60_000;
const LATE_MS = 10 * 60_000;
const FURTHEST_MS = 28 * 86_400_000;

export const startCalendarReminders = Effect.gen(function* () {
  const active = captureBackend();
  const runtime = yield* calendarRuntime;
  const check = checkReminders();
  const refresh = yield* FiberHandle.makeRuntime<never>();
  const request = (delay = 0) => {
    if (!active() || runtime.stopped || !isUserExtensionEnabled(manifest)) return;
    refresh(supervised("Calendar.checkReminders", delay ? check.pipe(Effect.delay(delay)) : check));
  };
  const cancel = () => {
    runtime.reminders.generation++;
    for (const session of runtime.accounts.values()) clearReminders(session);
  };
  yield* onShutdown(cancel);
  yield* subscribe(() =>
    onSettingsChanged((_settings, patch) => {
      if (patch.calendarReminders === undefined) return;
      if (!patch.calendarReminders) cancel();
      request();
    }),
  );
  yield* subscribe(() =>
    onCalendarChanged((id) => {
      const session = runtime.accounts.get(id);
      if (session) clearReminders(session);
      request(1_000);
    }),
  );
  let shownBefore: string | undefined | null = null;
  yield* subscribe(() =>
    onUiPreferencesChanged((ui) => {
      if (ui[SHOWN] === shownBefore) return;
      shownBefore = ui[SHOWN];
      cancel();
      request();
    }),
  );
  yield* Effect.forkScoped(periodic("Calendar.reminders", CHECK_MS, Effect.sync(request)));
});

const SHOWN = "calendar:shown";
const readReminders = S.decodeUnknownSync(S.Record(recordKey, S.Unknown));

function shownOf(ui: UiPreferences): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(ui[SHOWN] ?? "{}");
    return readReminders(value);
  } catch {
    return {};
  }
}

function source(account: MailAccount, owner: () => boolean) {
  const session = calendarSession(account.id);
  const mailbox = mailboxSession(account.id);
  return { account, session, current: () => owner() && session.current() && mailbox.current() };
}

export const checkReminders = Effect.fnUntraced(function* (
  time?: number,
): Effect.fn.Return<void, Error> {
  const runtime = yield* calendarRuntime;
  if (runtime.stopped || !isUserExtensionEnabled(manifest)) return;
  const now = time ?? (yield* Clock.currentTimeMillis);
  const { reminders } = runtime;
  const owner = captureAccount();
  const generation = ++reminders.generation;
  const current = () => owner() && !runtime.stopped && generation === reminders.generation;
  yield* Effect.gen(function* () {
    const reminding = (yield* readSettings).calendarReminders;
    if (!current()) return;
    const accounts = yield* listAccounts();
    if (!current()) return;
    const off = turnedOffCalendars();
    const sources = accounts
      .filter((a) => calendarProvider(a) && !off.has(a.id))
      .map((a) => source(a, owner));
    const shown = shownOf(yield* readUiPreferences());
    if (!current()) return;

    yield* Effect.gen(function* () {
      const copy = accountDataId();
      if (reminders.owner !== copy) {
        reminders.owner = copy;
        reminders.fired.clear();
      }
      for (const [key, at] of reminders.fired) if (at <= now - LATE_MS) reminders.fired.delete(key);
      for (const session of runtime.accounts.values()) clearReminders(session);
      const upcoming = new Map<string, UpcomingEvent>();
      for (const target of sources) {
        if (target.current()) yield* checkAccount(target, now, shown, reminding, upcoming);
      }
      yield* (yield* Notifications).showUpcoming(
        [...upcoming.values()].sort((a, b) => a.startMs - b.startMs),
      );
    }).pipe(undisturbed);
  }).pipe(
    Effect.catch((err) =>
      Effect.sync(() => {
        if (current()) logger.failure("calendar-reminders", "checking for reminders failed", err);
      }),
    ),
  );
});

type Target = ReturnType<typeof source>;
type SyncedCalendar = calendarStore.StoredList["calendars"][number];

function isShown(shown: Record<string, unknown>, accountId: string, calendar: SyncedCalendar) {
  if (shown[`group:${accountId}`] === false) return false;
  const chosen = shown[`${accountId}|${calendar.id}`];
  return typeof chosen === "boolean" ? chosen : !calendar.hiddenByDefault;
}

const checkAccount = Effect.fnUntraced(function* (
  target: Target,
  now: number,
  shown: Record<string, unknown>,
  reminding: boolean,
  upcoming: Map<string, UpcomingEvent>,
) {
  const accountId = target.account.id;
  const calendars = (yield* calendarStore.getList(accountId))?.calendars ?? [];
  const attended = calendars.filter((c) => c.owned && isShown(shown, accountId, c));
  for (const calendar of attended) {
    const events = (yield* calendarStore.eventsIn(
      accountId,
      calendar.id,
      now - LATE_MS,
      now + FURTHEST_MS + CHECK_MS,
    )).filter((event) => event.status !== "cancelled" && event.response !== "declined");
    for (const event of events) {
      addUpcoming(upcoming, accountId, calendar.id, event, now);
      if (reminding) yield* scheduleReminders(target, calendar, event, now);
    }
  }
});

function addUpcoming(
  upcoming: Map<string, UpcomingEvent>,
  accountId: string,
  calendarId: string,
  event: CalendarEvent,
  now: number,
) {
  const { startMs, endMs } = calendarStore.timesOf(event);
  const dayAfterTomorrow = new Date(now).setHours(48, 0, 0, 0);
  if (event.allDay || endMs <= now || startMs >= dayAfterTomorrow) return;
  upcoming.set(`${startMs}:${event.title}`, {
    title: event.title || "Untitled event",
    startMs,
    endMs,
    meetingLink: event.meetingLink,
    ref: { accountId, calendarId, id: event.id, startMs },
  });
}

function reminderMinutes(event: CalendarEvent, calendar: SyncedCalendar): number[] {
  const calendarDefault = event.allDay ? null : calendar.reminders;
  return event.reminders ?? calendarDefault ?? [];
}

const scheduleReminders = Effect.fnUntraced(function* (
  target: Target,
  calendar: SyncedCalendar,
  event: CalendarEvent,
  now: number,
) {
  const timers = target.session.reminders;
  const { fired } = (yield* calendarRuntime).reminders;
  const { startMs } = calendarStore.timesOf(event);
  const times = reminderMinutes(event, calendar).map((minutes) => ({
    key: `${startMs}:${minutes}:${event.title}`,
    at: startMs - minutes * 60_000,
  }));
  for (const { key, at } of times) {
    const dueBeforeNextCheck = at > now - LATE_MS && at <= now + CHECK_MS + 60_000;
    if (!dueBeforeNextCheck || fired.has(key) || timers.has(key)) continue;
    const fire = Effect.gen(function* () {
      if (timers.get(key) !== timer) return;
      timers.delete(key);
      if (!target.current() || fired.has(key)) return;
      fired.set(key, at);
      const firedAt = yield* Clock.currentTimeMillis;
      const tooLate = firedAt - at > LATE_MS;
      const laterOneIsDue = times.some((other) => other.at > at && other.at <= firedAt);
      if (!tooLate && !laterOneIsDue)
        yield* remind(target.account, calendar.id, event, startMs, firedAt);
    });
    const timer: Fiber.Fiber<void> = yield* Effect.forkIn(
      Effect.delay(fire, Math.max(0, at - (yield* Clock.currentTimeMillis))),
      (yield* calendarRuntime).scope,
    );
    timers.set(key, timer);
  }
});

const DAY_MS = 86_400_000;

const dayStart = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);

export function whenText(startMs: number, allDay: boolean, now: number): string {
  const minutes = Math.round((startMs - now) / 60_000);
  if (!allDay && minutes < 0) return `Started ${-minutes} minute${minutes === -1 ? "" : "s"} ago`;
  if (!allDay && minutes < 1) return "Now";
  if (!allDay && minutes < 60) return `In ${minutes} minute${minutes === 1 ? "" : "s"}`;
  const days = Math.round((dayStart(startMs) - dayStart(now)) / DAY_MS);
  const day =
    days === 0
      ? "Today"
      : days === 1
        ? "Tomorrow"
        : new Date(startMs).toLocaleDateString(undefined, {
            weekday: "short",
            month: "short",
            day: "numeric",
          });
  if (allDay) return day;
  const time = new Date(startMs).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  return `${day} at ${time}`;
}

const remind = Effect.fnUntraced(function* (
  account: MailAccount,
  calendarId: string,
  event: CalendarEvent,
  startMs: number,
  now: number,
) {
  const when = whenText(startMs, event.allDay, now);
  yield* (yield* Notifications).notify({
    category: "calendar",
    title: `Calendar · ${accountLabel(account)}`,
    subtitle: event.title || "Untitled event",
    body: event.location ? `${when} · ${event.location}` : when,
    event: { accountId: account.id, calendarId, id: event.id, startMs },
    ...(event.meetingLink ? { join: event.meetingLink } : {}),
  });
});
