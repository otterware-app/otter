import type * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import { onShutdown, periodic, subscribe, supervised } from "../runtime/background.ts";
import { attempt } from "../runtime/effects.ts";
import { logger } from "../runtime/logger.ts";
import { platform } from "../runtime/platform.ts";
import { capabilitiesOf } from "../mail/providers/index.ts";
import type { UpcomingEvent } from "@otter/contracts";
import type { CalendarEvent } from "../mail/providers/provider.ts";
import type { MailAccount } from "@otter/contracts/mail-model";
import { listAccounts } from "../mail/accounts/account-store.ts";
import * as calendarStore from "./calendar-store.ts";
import { onCalendarChanged, turnedOffCalendars } from "./calendar-sync.ts";
import { accountLabel } from "../mail/sync/notifier.ts";
import {
  getUiPreferences,
  onUiPreferencesChanged,
  type UiPreferences,
} from "../preferences/preferences.ts";
import { getSettings, onSettingsChanged } from "../preferences/settings-store.ts";

const CHECK_MS = 5 * 60_000;
/** A reminder missed by this much (asleep, or the event just added) still shows. */
const LATE_MS = 10 * 60_000;
/** Google's furthest reminder: four weeks. */
const FURTHEST_MS = 28 * 86_400_000;

/** Reminders waiting to fire, by account, replaced by each check that reads the account. */
const pending = new Map<string, Map<string, Fiber.Fiber<void>>>();
/** Reminders shown, by when and what, with when they were due: one event on two calendars or mailboxes reminds once. */
const reminded = new Map<string, number>();

export const startCalendarReminders = Effect.gen(function* () {
  const check = attempt((signal) => checkReminders(Date.now(), signal));
  const refresh = yield* FiberHandle.makeRuntime<never>();
  const request = (delay = 0) => {
    refresh(supervised("Calendar.checkReminders", check).pipe(Effect.delay(delay)));
  };
  yield* onShutdown(() => {
    clearPending();
    reminded.clear();
  });
  yield* subscribe(() =>
    onSettingsChanged((_settings, patch) => {
      if (patch.calendarReminders !== undefined) request();
    }),
  );
  yield* subscribe(() => onCalendarChanged(() => request(1_000)));
  let shownBefore: string | undefined;
  yield* subscribe(() =>
    onUiPreferencesChanged((ui) => {
      if (ui[SHOWN] === shownBefore) return;
      shownBefore = ui[SHOWN];
      request();
    }),
  );
  yield* Effect.forkScoped(periodic("Calendar.reminders", CHECK_MS, check));
});

const SHOWN = "calendar:shown";

/**
 * What the Calendar turned on or off (the web app's calendars.ts): a calendar by
 * `<accountId>|<calendarId>`, a mailbox's whole group by `group:<accountId>`.
 */
function shownOf(ui: UiPreferences): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(ui[SHOWN] ?? "{}");
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Reminders due before the next check, as each event (or its calendar) says, from the calendars shown. */
export async function checkReminders(now = Date.now(), signal?: AbortSignal): Promise<void> {
  try {
    for (const [key, at] of reminded) if (at <= now - LATE_MS) reminded.delete(key);
    const reminding = (await getSettings()).calendarReminders;
    if (signal?.aborted) return;
    if (!reminding) clearPending();
    const off = turnedOffCalendars();
    const accounts = (await listAccounts()).filter(
      (a) => capabilitiesOf(a)?.calendar && !off.has(a.id),
    );
    for (const id of pending.keys()) if (!accounts.some((a) => a.id === id)) clearPending(id);
    const shown = shownOf(await getUiPreferences());
    if (signal?.aborted) return;
    const upcoming = new Map<string, UpcomingEvent>();
    for (const account of accounts) checkAccount(account, now, shown, reminding, upcoming);
    platform().showUpcoming?.([...upcoming.values()].sort((a, b) => a.startMs - b.startMs));
  } catch (err) {
    logger.failure("calendar-reminders", "checking for reminders failed", err);
  }
}

/** From the synced calendars (calendar-sync.ts), so a check costs no request. */
function checkAccount(
  account: MailAccount,
  now: number,
  shown: Record<string, unknown>,
  reminding: boolean,
  upcoming: Map<string, UpcomingEvent>,
): void {
  const list = calendarStore.getList(account.id);
  if (!list) return;
  const dayAfterTomorrow = new Date(now).setHours(48, 0, 0, 0);
  const on = (calendarId: string, hiddenByDefault: boolean) => {
    if (shown[`group:${account.id}`] === false) return false;
    const chosen = shown[`${account.id}|${calendarId}`];
    return typeof chosen === "boolean" ? chosen : !hiddenByDefault;
  };
  clearPending(account.id);
  const timers = new Map<string, Fiber.Fiber<void>>();
  if (reminding) pending.set(account.id, timers);
  // Only the mailbox's own calendars: someone else's shared one, or a subscription, isn't yours to attend.
  for (const calendar of list.calendars) {
    if (!calendar.owned || !on(calendar.id, calendar.hiddenByDefault)) continue;
    const events = calendarStore.eventsIn(
      account.id,
      calendar.id,
      now - LATE_MS,
      now + FURTHEST_MS + CHECK_MS,
    );
    for (const event of events) {
      if (event.status === "cancelled" || event.response === "declined") continue;
      const { startMs, endMs } = calendarStore.timesOf(event);
      if (!event.allDay && endMs > now && startMs < dayAfterTomorrow)
        upcoming.set(`${startMs}:${event.title}`, {
          title: event.title || "Untitled event",
          startMs,
          endMs,
          meetingLink: event.meetingLink,
          ref: { accountId: account.id, calendarId: calendar.id, id: event.id, startMs },
        });
      if (!reminding) continue;
      // Google doesn't say an all-day event's default notifications.
      const minutes = event.reminders ?? (event.allDay ? [] : (calendar.reminders ?? []));
      const times = minutes.map((m) => ({
        key: `${startMs}:${m}:${event.title}`,
        at: startMs - m * 60_000,
      }));
      for (const { key, at } of times) {
        if (at <= now - LATE_MS || at > now + CHECK_MS + 60_000) continue;
        if (reminded.has(key) || timers.has(key)) continue;
        const fire = () => {
          timers.delete(key);
          if (reminded.has(key)) return;
          reminded.set(key, at);
          const firedAt = Date.now();
          // Too late (the computer slept), or a later one of the event is due too: that one shows.
          if (firedAt - at > LATE_MS || times.some((o) => o.at > at && o.at <= firedAt)) return;
          remind(account, calendar.id, event, startMs);
        };
        timers.set(
          key,
          Effect.runFork(Effect.sync(fire).pipe(Effect.delay(Math.max(0, at - now)))),
        );
      }
    }
  }
}

function clearPending(accountId?: string): void {
  for (const [id, timers] of pending) {
    if (accountId && id !== accountId) continue;
    for (const fiber of timers.values()) fiber.interruptUnsafe();
    pending.delete(id);
  }
}

const DAY_MS = 86_400_000;

const dayStart = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);

/** "In 10 minutes", "Now", "Started 2 minutes ago", "Today at 3:00 PM", "Tomorrow". */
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

function remind(
  account: MailAccount,
  calendarId: string,
  event: CalendarEvent,
  startMs: number,
): void {
  const when = whenText(startMs, event.allDay, Date.now());
  platform().notify({
    category: "calendar",
    title: `Calendar · ${accountLabel(account)}`,
    subtitle: event.title || "Untitled event",
    body: event.location ? `${when} · ${event.location}` : when,
    event: { accountId: account.id, calendarId, id: event.id, startMs },
    ...(event.meetingLink ? { join: event.meetingLink } : {}),
  });
}
