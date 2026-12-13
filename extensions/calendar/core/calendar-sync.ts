import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type { AccountCalendars, CalendarInfo } from "@otter/contracts/calendar";
import type { MailAccount } from "@otter/contracts/mail-model";
import type { CalendarWatchResponse } from "@otter/contracts/relay";
import { measure } from "@otter/shared/error-reports";
import { periodic } from "@otter/runtime/background";
import { isUserExtensionEnabled } from "@otter/runtime/modules";
import { manifest } from "../manifest.ts";
import { platform } from "@otter/runtime/platform";
import { captureBackend } from "@otter/runtime/cache";
import { attempt } from "@otter/runtime/effects";
import { logger } from "@otter/runtime/logger";
import {
  calendarProvider,
  providerForAccount,
  runInBackground,
  calendarErrorKind,
} from "./providers/index.ts";
import { isSignedIn } from "@otter/runtime/connections/sign-in-state";
import { NoCalendarAccess } from "./providers/provider.ts";
import { isAccountId, listAccounts } from "@otter/runtime/connections/account-store";
import { syncFailed, syncSucceeded, syncTags } from "@otter/runtime/connections/sync-health";
import {
  forgetRefusals,
  generationOf,
  noteAllowed,
  noteRefused,
} from "@otter/runtime/connections/access";
import { linkedAccountIds } from "@otter/runtime/connections/linked-accounts";
import { getOtterUser, relayRequest } from "@otter/runtime/identity/otter-account";
import { realtime } from "@otter/runtime/identity/realtime";
import * as store from "./calendar-store.ts";
import { calendarOf, noteFailure, syncCalendar } from "./windows.ts";
import {
  type CalendarSession,
  calendarSession,
  calendarRuntime,
  calendarState,
  closeCalendarAccount,
  changed,
  Superseded,
} from "./session.ts";

const TICK_MS = 60_000;
const POLL_MS = 3 * 60_000;
const PUSHED_POLL_MS = 15 * 60_000;
const LIST_STALE_MS = 15 * 60_000;
const ASKED_COOLDOWN_MS = 30_000;
const SETTLE_MS = 2_000;

export const turnedOffCalendars = (): ReadonlySet<string> => calendarRuntime().turnedOff;

export function onCalendarChanged(listener: (accountId: string) => void): () => void {
  const { listeners } = calendarRuntime();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function followCalendarsOff(value: string | undefined): void {
  let off: string[] = [];
  try {
    const parsed: unknown = JSON.parse(value ?? "[]");
    if (Array.isArray(parsed)) off = parsed.filter((e): e is string => typeof e === "string");
  } catch {
    // Unreadable: treat every calendar as on.
  }
  const was = turnedOffCalendars();
  const turnedOff = new Set(off);
  calendarRuntime().turnedOff = turnedOff;
  for (const id of turnedOff) if (!was.has(id) && isAccountId(id)) forgetCalendarAccount(id);
  if ([...was].some((id) => !turnedOff.has(id))) void syncDueCalendars("asked");
}

const syncable = (account: MailAccount) =>
  Boolean(calendarProvider(account)) &&
  isSignedIn(account) &&
  !turnedOffCalendars().has(account.id);

async function refreshList(session: CalendarSession): Promise<store.StoredList | null> {
  const { accountId, assertActive: check } = session;
  const generation = generationOf(accountId);
  let list: store.StoredList;
  try {
    const calendars = await calendarOf(accountId).listCalendars(accountId, check);
    check();
    noteAllowed(accountId, "listCalendars", generation);
    list = { calendars, syncedAt: Date.now() };
  } catch (error) {
    check();
    if (!(error instanceof NoCalendarAccess)) {
      logger.failure(
        "calendar-sync",
        `Couldn't list ${accountId}'s calendars`,
        error,
        syncTags(accountId),
      );
      return null;
    }
    noteRefused(accountId, "listCalendars", generation);
    const primary: CalendarInfo = {
      id: "primary",
      name: accountId,
      color: null,
      primary: true,
      writable: true,
      hiddenByDefault: false,
      owned: true,
      meetings: null,
      // The calendar's own defaults can't be read without the list: Google's default.
      reminders: [10],
      reminderLimit: 5,
    };
    list = { calendars: [primary], needsAccess: true, syncedAt: Date.now() };
  }
  check();
  const before = store.getList(accountId);
  store.saveList(accountId, list);
  if (JSON.stringify({ ...before, syncedAt: 0 }) !== JSON.stringify({ ...list, syncedAt: 0 }))
    changed(session);
  return list;
}

/** Old, or kept before calendars said whose they are and when their events notify. */
const listStale = (list: { syncedAt: number; calendars: CalendarInfo[] }) =>
  Date.now() - list.syncedAt > LIST_STALE_MS ||
  list.calendars.some((c) => typeof c.owned !== "boolean" || !Array.isArray(c.reminders));

/** Stored first: the network's answer, when it differs, comes as a change. */
export async function accountCalendars(session: CalendarSession): Promise<AccountCalendars> {
  session.assertActive();
  const { accountId } = session;
  const stored = store.getList(accountId);
  const list = stored ?? (await refreshList(session));
  session.assertActive();
  if (stored && listStale(stored)) syncAccountSoon(session, 0);
  if (!list) return { accountId, calendars: [], error: "failed" };
  return {
    accountId,
    calendars: list.calendars,
    ...(list.needsAccess ? { needsAccess: true } : {}),
  };
}

async function runSync(session: CalendarSession): Promise<void> {
  const { accountId, assertActive: check } = session;
  check();
  let list = store.getList(accountId);
  if (!list || list.needsAccess || listStale(list)) list = (await refreshList(session)) ?? list;
  if (!list) return;
  let any = false;
  let failed: unknown = null;
  for (const calendar of list.calendars) {
    check();
    try {
      any = (await syncCalendar(session, calendar.id)) || any;
      calendarState(session, calendar.id).failure = undefined;
    } catch (error) {
      if (error instanceof Superseded) continue;
      check();
      noteFailure(session, calendar.id, error);
      if (!(error instanceof NoCalendarAccess)) failed ??= error;
      logger.info("calendar-sync", "A calendar didn't sync", {
        accountId,
        error: String(error).slice(0, 200),
      });
    }
  }
  check();
  if (any) changed(session);
  if (failed) syncFailed("calendar", accountId, failed, calendarErrorKind(accountId, failed));
  else syncSucceeded("calendar", accountId);
  check();
  await watch(session, list.calendars).catch((err: unknown) => {
    if (!session.current()) return;
    logger.failure(
      "calendar-sync",
      `Couldn't watch ${accountId}'s calendars`,
      err,
      syncTags(accountId),
    );
  });
}

async function watch(session: CalendarSession, calendars: CalendarInfo[]): Promise<void> {
  const { accountId, assertActive: check } = session;
  const email = accountId.toLowerCase();
  const calendar = calendarOf(accountId);
  if (!getOtterUser() || !linkedAccountIds().has(email)) {
    session.pushed = false;
    session.target = undefined;
    await calendar.stopWatchingEvents(accountId, check);
    return;
  }
  if (!session.target) {
    const target = await relayRequest<CalendarWatchResponse>("POST", "/v1/calendar/watch", {
      email,
    });
    check();
    session.target = target;
  }
  const { notificationUrl, token } = session.target;
  const watching = await calendar.watchEvents(
    accountId,
    calendars.map((c) => c.id),
    { notificationUrl, token },
    check,
  );
  check();
  session.pushed = watching;
}

function sync(session: CalendarSession): Promise<void> {
  if (!session.current()) return Promise.resolve();
  const { accountId } = session;
  const { running } = calendarRuntime();
  const current = running.get(session);
  if (current) {
    session.rerun = true;
    return Effect.runPromise(Effect.asVoid(Fiber.await(current)));
  }
  const work = attempt(() => {
    session.assertActive();
    return runInBackground(accountId, () =>
      measure("calendar sync", "calendar.sync", () => runSync(session), syncTags(accountId)),
    );
  }).pipe(
    Effect.withSpan("Calendar.sync"),
    Effect.catch((error) =>
      Effect.sync(() => {
        if (error instanceof Superseded || !session.current()) return;
        syncFailed("calendar", accountId, error, calendarErrorKind(accountId, error));
        logger.failure("calendar-sync", `${accountId} didn't sync`, error, syncTags(accountId));
      }),
    ),
  );
  const job = running.start(session, work);
  job.addObserver(() => {
    if (!session.current()) return;
    session.lastSyncAt = Date.now();
    if (session.rerun) {
      session.rerun = false;
      void sync(session);
    }
  });
  return Effect.runPromise(Effect.asVoid(Fiber.await(job)));
}

export function syncAccountSoon(session: CalendarSession, delay = SETTLE_MS): void {
  if (!session.current() || !calendarProvider(session.accountId)) return;
  session.pending?.interruptUnsafe();
  session.pending = Effect.runFork(
    Effect.gen(function* () {
      yield* Effect.sleep(delay);
      session.pending = undefined;
      yield* Effect.promise(() => sync(session));
    }),
  );
}

/** A change the relay passed on, by mailbox address. */
export async function calendarPushed(email: string): Promise<void> {
  if (!isUserExtensionEnabled(manifest)) return;
  const current = captureBackend();
  const accounts = await listAccounts();
  if (!current() || calendarRuntime().stopped) return;
  for (const account of accounts)
    if (account.email.toLowerCase() === email.toLowerCase() && syncable(account))
      void sync(calendarSession(account.id));
}

/** Every account due: polled, or (`asked`, the calendar on screen) not synced for a moment. */
export async function syncDueCalendars(reason: "timer" | "asked" | "push"): Promise<void> {
  if (!isUserExtensionEnabled(manifest)) return;
  const current = captureBackend();
  const live = realtime().state === "live";
  const accounts = await listAccounts();
  if (!current() || calendarRuntime().stopped) return;
  for (const account of accounts) {
    if (!syncable(account)) continue;
    const session = calendarSession(account.id);
    const since = Date.now() - session.lastSyncAt;
    const due =
      reason === "push"
        ? true
        : reason === "asked"
          ? since > ASKED_COOLDOWN_MS
          : since > (live && session.pushed ? PUSHED_POLL_MS : POLL_MS);
    if (due) void sync(session);
  }
}

export const startCalendarSync = Effect.gen(function* () {
  yield* Effect.forkScoped(
    periodic(
      "Calendar.sync",
      TICK_MS,
      attempt(() => syncDueCalendars("timer")),
    ),
  );
});

export function pauseCalendars() {
  const runtime = calendarRuntime();
  runtime.reminders.generation++;
  for (const id of runtime.accounts.keys()) forgetCalendarAccount(id);
  platform().showUpcoming?.([]);
}

export function forgetCalendarAccount(accountId: string): void {
  forgetRefusals(accountId);
  closeCalendarAccount(accountId);
  void providerForAccount(accountId)
    ?.stopWatchingEvents(accountId)
    .catch(() => {});
  store.removeAccount(accountId);
  for (const listener of calendarRuntime().listeners) listener(accountId);
}
