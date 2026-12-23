import { measureEffect } from "@otter/shared/error-reports";
import { syncReason } from "@otter/runtime/connections/provider-failure";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type { AccountCalendars, CalendarInfo } from "@otter/contracts/calendar";
import type { MailAccount } from "@otter/contracts/mail-model";
import * as Result from "effect/Result";
import { CurrentLane } from "@otter/runtime/connections/requests";

import { periodic } from "@otter/runtime/background";
import { isUserExtensionEnabled } from "@otter/runtime/modules";
import { manifest } from "../manifest.ts";
import { Notifications } from "@otter/runtime/services";
import { captureBackend } from "@otter/runtime/scope";
import * as Clock from "effect/Clock";
import { undisturbed } from "@otter/runtime/sql-client";
import { logger } from "@otter/runtime/logger";
import { calendarProvider, providerForAccount } from "./providers/index.ts";
import { isSignedIn } from "@otter/runtime/connections/sign-in-state";
import { calendarValue, type CalendarSyncFailure } from "./providers/provider.ts";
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
} from "./session.ts";

const TICK_MS = 60_000;
const POLL_MS = 3 * 60_000;
const PUSHED_POLL_MS = 15 * 60_000;
const LIST_STALE_MS = 15 * 60_000;
const ASKED_COOLDOWN_MS = 30_000;
const SETTLE_MS = 2_000;

export const turnedOffCalendars = (): ReadonlySet<string> => calendarRuntime.current().turnedOff;

export function onCalendarChanged(listener: (accountId: string) => void): () => void {
  const { listeners } = calendarRuntime.current();
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const readDisabled = S.decodeUnknownSync(S.mutable(S.Array(S.Unknown)));

export const followCalendarsOff = Effect.fnUntraced(function* (value: string | undefined) {
  let off: string[] = [];
  try {
    off = readDisabled(JSON.parse(value ?? "[]")).filter((e): e is string => typeof e === "string");
  } catch {}
  const was = turnedOffCalendars();
  const turnedOff = new Set(off);
  (yield* calendarRuntime).turnedOff = turnedOff;
  for (const id of turnedOff) if (!was.has(id) && isAccountId(id)) yield* forgetCalendarAccount(id);
  if ([...was].some((id) => !turnedOff.has(id))) yield* syncDueCalendars("asked");
});

const syncable = (account: MailAccount) =>
  Boolean(calendarProvider(account)) &&
  isSignedIn(account) &&
  !turnedOffCalendars().has(account.id);

const refreshList = Effect.fnUntraced(function* (
  session: CalendarSession,
): Effect.fn.Return<store.StoredList | null, CalendarSyncFailure> {
  const { accountId, assertActive: check } = session;
  const generation = generationOf(accountId);
  let list: store.StoredList;
  const result = yield* Effect.result(
    calendarValue(() => calendarOf(accountId)).pipe(
      Effect.flatMap((provider) => provider.listCalendars(accountId, check)),
    ),
  );
  yield* calendarValue(check);
  if (Result.isSuccess(result)) {
    const calendars = result.success;
    noteAllowed(accountId, "listCalendars", generation);
    list = { calendars, syncedAt: yield* Clock.currentTimeMillis };
  } else {
    const error = result.failure;
    if (error._tag !== "NoCalendarAccess") {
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
      reminders: [10],
      reminderLimit: 5,
    };
    list = { calendars: [primary], needsAccess: true, syncedAt: yield* Clock.currentTimeMillis };
  }
  const before = yield* undisturbed(
    Effect.gen(function* () {
      yield* calendarValue(check);
      const before = yield* store.getList(accountId);
      yield* store.saveList(accountId, list);
      return before;
    }),
  );
  if (JSON.stringify({ ...before, syncedAt: 0 }) !== JSON.stringify({ ...list, syncedAt: 0 }))
    changed(session);
  return list;
});

const listStale = (list: store.StoredList, now: number) =>
  now - list.syncedAt > LIST_STALE_MS ||
  list.calendars.some((c) => typeof c.owned !== "boolean" || !Array.isArray(c.reminders));

export const accountCalendars = Effect.fnUntraced(function* (
  session: CalendarSession,
): Effect.fn.Return<AccountCalendars, CalendarSyncFailure> {
  yield* calendarValue(session.assertActive);
  const { accountId } = session;
  const stored = yield* store.getList(accountId);
  const list = stored ?? (yield* refreshList(session));
  yield* calendarValue(session.assertActive);
  if (stored && listStale(stored, yield* Clock.currentTimeMillis))
    yield* syncAccountSoon(session, 0);
  if (!list) return { accountId, calendars: [], error: "failed" };
  return {
    accountId,
    calendars: list.calendars,
    ...(list.needsAccess ? { needsAccess: true } : {}),
  };
});

const runSync = Effect.fnUntraced(function* (
  session: CalendarSession,
): Effect.fn.Return<void, CalendarSyncFailure> {
  const { accountId, assertActive: check } = session;
  yield* calendarValue(check);
  let list = yield* store.getList(accountId);
  if (!list || list.needsAccess || listStale(list, yield* Clock.currentTimeMillis))
    list = (yield* refreshList(session)) ?? list;
  if (!list) return;
  let any = false;
  let failed: CalendarSyncFailure | null = null;
  for (const calendar of list.calendars) {
    yield* calendarValue(check);
    const result = yield* Effect.result(
      syncCalendar(session, calendar.id).pipe(
        Effect.catchTag("Superseded", () => Effect.succeed(null)),
      ),
    );
    if (Result.isSuccess(result)) {
      if (result.success === null) continue;
      any = result.success || any;
      calendarState(session, calendar.id).failure = undefined;
    } else {
      const error = result.failure;
      yield* calendarValue(check);
      noteFailure(session, calendar.id, error);
      if (error._tag !== "NoCalendarAccess") failed ??= error;
      logger.info("calendar-sync", "A calendar didn't sync", {
        accountId,
        error: String(error).slice(0, 200),
      });
    }
  }
  yield* calendarValue(check);
  if (any) changed(session);
  if (failed) syncFailed("calendar", accountId, failed, syncReason(failed));
  else syncSucceeded("calendar", accountId);
  yield* calendarValue(check);
  yield* watch(session, list.calendars).pipe(
    Effect.catch((err) =>
      Effect.sync(() => {
        if (!session.current()) return;
        logger.failure(
          "calendar-sync",
          `Couldn't watch ${accountId}'s calendars`,
          err,
          syncTags(accountId),
        );
      }),
    ),
  );
});
const readPushTarget = S.decodeUnknownEffect(
  S.Struct({ notificationUrl: S.String, token: S.String }),
);

const watch = Effect.fnUntraced(function* (session: CalendarSession, calendars: CalendarInfo[]) {
  const { accountId, assertActive: check } = session;
  const email = accountId.toLowerCase();
  const calendar = yield* calendarValue(() => calendarOf(accountId));
  if (!getOtterUser() || !(yield* linkedAccountIds).has(email)) {
    session.pushed = false;
    session.target = undefined;
    yield* calendar.stopWatchingEvents(accountId, check);
    return;
  }
  if (!session.target) {
    const target = yield* Effect.uninterruptible(
      relayRequest("POST", "/v1/calendar/watch", { email }),
    ).pipe(Effect.flatMap(readPushTarget));
    yield* calendarValue(check);
    session.target = target;
  }
  const { notificationUrl, token } = session.target;
  const watching = yield* calendar.watchEvents(
    accountId,
    calendars.map((c) => c.id),
    { notificationUrl, token },
    check,
  );
  yield* calendarValue(check);
  session.pushed = watching;
});

const startSync = Effect.fnUntraced(function* (session: CalendarSession) {
  if (!session.current()) return;
  const { accountId } = session;
  const { running, scope } = yield* calendarRuntime;
  const current = running.get(session);
  if (current) {
    session.rerun = true;
    return current;
  }
  const sync = runSync(session).pipe(
    Effect.provideService(CurrentLane, "sync"),
    (work) => measureEffect("calendar sync", "calendar.sync", work, syncTags(accountId)),
    Effect.catchTag("Superseded", () => Effect.void),
    Effect.catch((error) =>
      Effect.sync(() => {
        if (!session.current()) return;
        syncFailed("calendar", accountId, error, syncReason(error));
        logger.failure("calendar-sync", `${accountId} didn't sync`, error, syncTags(accountId));
      }),
    ),
  );
  const work = Effect.gen(function* () {
    for (;;) {
      yield* sync;
      if (!session.current()) return;
      session.lastSyncAt = yield* Clock.currentTimeMillis;
      if (!session.rerun) return;
      session.rerun = false;
    }
  });
  return yield* running.start(session, work, scope);
});

export const syncAccountSoon = Effect.fnUntraced(function* (
  session: CalendarSession,
  delay = SETTLE_MS,
) {
  if (!session.current() || !calendarProvider(session.accountId)) return;
  session.pending?.interruptUnsafe();
  session.pending = yield* Effect.forkIn(
    Effect.gen(function* () {
      yield* Effect.sleep(delay);
      session.pending = undefined;
      const job = yield* startSync(session);
      if (job) yield* Fiber.await(job);
    }),
    (yield* calendarRuntime).scope,
  );
});

export const calendarPushed = Effect.fnUntraced(function* (email: string) {
  if (!isUserExtensionEnabled(manifest)) return;
  const current = captureBackend();
  const accounts = yield* listAccounts();
  if (!current() || (yield* calendarRuntime).stopped) return;
  for (const account of accounts)
    if (account.email.toLowerCase() === email.toLowerCase() && syncable(account))
      yield* startSync(calendarSession(account.id));
});

export const syncDueCalendars = Effect.fnUntraced(function* (reason: "timer" | "asked" | "push") {
  if (!isUserExtensionEnabled(manifest)) return;
  const current = captureBackend();
  const live = (yield* realtime).state === "live";
  const accounts = yield* listAccounts();
  if (!current() || (yield* calendarRuntime).stopped) return;
  for (const account of accounts) {
    if (!syncable(account)) continue;
    const session = calendarSession(account.id);
    const since = (yield* Clock.currentTimeMillis) - session.lastSyncAt;
    const due =
      reason === "push"
        ? true
        : reason === "asked"
          ? since > ASKED_COOLDOWN_MS
          : since > (live && session.pushed ? PUSHED_POLL_MS : POLL_MS);
    if (due) yield* startSync(session);
  }
});

export const startCalendarSync = Effect.gen(function* () {
  yield* Effect.forkScoped(periodic("Calendar.sync", TICK_MS, syncDueCalendars("timer")));
});

export const pauseCalendars = Effect.gen(function* () {
  const runtime = yield* calendarRuntime;
  runtime.reminders.generation++;
  for (const id of runtime.accounts.keys()) yield* forgetCalendarAccount(id);
  yield* (yield* Notifications).showUpcoming([]);
});

export const forgetCalendarAccount = Effect.fnUntraced(function* (accountId: string) {
  forgetRefusals(accountId);
  closeCalendarAccount(accountId);
  const provider = providerForAccount(accountId);
  if (provider)
    yield* Effect.forkIn(
      provider.stopWatchingEvents(accountId).pipe(Effect.ignore),
      (yield* calendarRuntime).scope,
      { startImmediately: true },
    );
  yield* store.removeAccount(accountId);
  for (const listener of (yield* calendarRuntime).listeners) listener(accountId);
}, undisturbed);
