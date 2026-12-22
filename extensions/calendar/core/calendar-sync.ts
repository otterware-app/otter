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
import { platform } from "@otter/runtime/platform";
import { captureBackend } from "@otter/runtime/cache";
import { measure } from "@otter/shared/error-reports";
import { undisturbed } from "@otter/runtime/sql-client";
import { asError, evaluate } from "@otter/runtime/effects";
import { logger } from "@otter/runtime/logger";
import { calendarProvider, providerForAccount, calendarErrorKind } from "./providers/index.ts";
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
const readDisabled = S.decodeUnknownSync(S.mutable(S.Array(S.Unknown)));

export function followCalendarsOff(value: string | undefined): void {
  let off: string[] = [];
  try {
    off = readDisabled(JSON.parse(value ?? "[]")).filter((e): e is string => typeof e === "string");
  } catch {
    // Unreadable: treat every calendar as on.
  }
  const was = turnedOffCalendars();
  const turnedOff = new Set(off);
  calendarRuntime().turnedOff = turnedOff;
  for (const id of turnedOff)
    if (!was.has(id) && isAccountId(id)) Effect.runFork(forgetCalendarAccount(id));
  if ([...was].some((id) => !turnedOff.has(id))) Effect.runFork(syncDueCalendars("asked"));
}

const syncable = (account: MailAccount) =>
  Boolean(calendarProvider(account)) &&
  isSignedIn(account) &&
  !turnedOffCalendars().has(account.id);

const refreshList = Effect.fnUntraced(function* (
  session: CalendarSession,
): Effect.fn.Return<store.StoredList | null, Error> {
  const { accountId, assertActive: check } = session;
  const generation = generationOf(accountId);
  let list: store.StoredList;
  const result = yield* Effect.result(
    evaluate(() => calendarOf(accountId)).pipe(
      Effect.flatMap((provider) => provider.listCalendars(accountId, check)),
    ),
  );
  yield* evaluate(check);
  if (Result.isSuccess(result)) {
    const calendars = result.success;
    noteAllowed(accountId, "listCalendars", generation);
    list = { calendars, syncedAt: Date.now() };
  } else {
    const error = result.failure;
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
  const before = yield* undisturbed(
    Effect.gen(function* () {
      yield* evaluate(check);
      const before = yield* store.getList(accountId);
      yield* store.saveList(accountId, list);
      return before;
    }),
  );
  if (JSON.stringify({ ...before, syncedAt: 0 }) !== JSON.stringify({ ...list, syncedAt: 0 }))
    changed(session);
  return list;
});

const listStale = (list: store.StoredList) =>
  Date.now() - list.syncedAt > LIST_STALE_MS ||
  list.calendars.some((c) => typeof c.owned !== "boolean" || !Array.isArray(c.reminders));

/** Stored first: the network's answer, when it differs, comes as a change. */
export const accountCalendars = Effect.fnUntraced(function* (
  session: CalendarSession,
): Effect.fn.Return<AccountCalendars, Error> {
  yield* evaluate(session.assertActive);
  const { accountId } = session;
  const stored = yield* store.getList(accountId);
  const list = stored ?? (yield* refreshList(session));
  yield* evaluate(session.assertActive);
  if (stored && listStale(stored)) syncAccountSoon(session, 0);
  if (!list) return { accountId, calendars: [], error: "failed" };
  return {
    accountId,
    calendars: list.calendars,
    ...(list.needsAccess ? { needsAccess: true } : {}),
  };
});

const runSync = Effect.fnUntraced(function* (
  session: CalendarSession,
): Effect.fn.Return<void, Error | Superseded> {
  const { accountId, assertActive: check } = session;
  yield* evaluate(check);
  let list = yield* store.getList(accountId);
  if (!list || list.needsAccess || listStale(list)) list = (yield* refreshList(session)) ?? list;
  if (!list) return;
  let any = false;
  let failed: unknown = null;
  for (const calendar of list.calendars) {
    yield* evaluate(check);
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
      yield* evaluate(check);
      noteFailure(session, calendar.id, error);
      if (!(error instanceof NoCalendarAccess)) failed ??= error;
      logger.info("calendar-sync", "A calendar didn't sync", {
        accountId,
        error: String(error).slice(0, 200),
      });
    }
  }
  yield* evaluate(check);
  if (any) changed(session);
  if (failed) syncFailed("calendar", accountId, failed, calendarErrorKind(accountId, failed));
  else syncSucceeded("calendar", accountId);
  yield* evaluate(check);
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

const watch = Effect.fnUntraced(function* (
  session: CalendarSession,
  calendars: CalendarInfo[],
): Effect.fn.Return<void, Error> {
  const { accountId, assertActive: check } = session;
  const email = accountId.toLowerCase();
  const calendar = yield* evaluate(() => calendarOf(accountId));
  if (!getOtterUser() || !(yield* linkedAccountIds).has(email)) {
    session.pushed = false;
    session.target = undefined;
    yield* calendar.stopWatchingEvents(accountId, check);
    return;
  }
  if (!session.target) {
    const target = yield* Effect.uninterruptible(
      relayRequest<unknown>("POST", "/v1/calendar/watch", { email }),
    ).pipe(Effect.flatMap(readPushTarget));
    yield* evaluate(check);
    session.target = target;
  }
  const { notificationUrl, token } = session.target;
  const watching = yield* calendar.watchEvents(
    accountId,
    calendars.map((c) => c.id),
    { notificationUrl, token },
    check,
  );
  yield* evaluate(check);
  session.pushed = watching;
});

function startSync(session: CalendarSession) {
  if (!session.current()) return;
  const { accountId } = session;
  const { running } = calendarRuntime();
  const current = running.get(session);
  if (current) {
    session.rerun = true;
    return current;
  }
  const sync = runSync(session).pipe(Effect.provideService(CurrentLane, "sync"));
  const work = Effect.callback<void, Error | Superseded>((resume, signal) => {
    const done = measure(
      "calendar sync",
      "calendar.sync",
      () => Effect.runPromise(sync, { signal }),
      syncTags(accountId),
    ).then(
      () => resume(Effect.void),
      (error) => resume(Effect.fail(asError(error))),
    );
    return Effect.promise(() => done);
  }).pipe(
    Effect.withSpan("Calendar.sync"),
    Effect.catchTag("Superseded", () => Effect.void),
    Effect.catch((error) =>
      Effect.sync(() => {
        if (!session.current()) return;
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
      startSync(session);
    }
  });
  return job;
}

export function syncAccountSoon(session: CalendarSession, delay = SETTLE_MS): void {
  if (!session.current() || !calendarProvider(session.accountId)) return;
  session.pending?.interruptUnsafe();
  session.pending = Effect.runFork(
    Effect.gen(function* () {
      yield* Effect.sleep(delay);
      session.pending = undefined;
      const job = startSync(session);
      if (job) yield* Fiber.await(job);
    }),
  );
}

/** A change the relay passed on, by mailbox address. */
export const calendarPushed = Effect.fnUntraced(function* (
  email: string,
): Effect.fn.Return<void, Error> {
  if (!isUserExtensionEnabled(manifest)) return;
  const current = captureBackend();
  const accounts = yield* listAccounts();
  if (!current() || calendarRuntime().stopped) return;
  for (const account of accounts)
    if (account.email.toLowerCase() === email.toLowerCase() && syncable(account))
      startSync(calendarSession(account.id));
});

/** Every account due: polled, or (`asked`, the calendar on screen) not synced for a moment. */
export const syncDueCalendars = Effect.fnUntraced(function* (
  reason: "timer" | "asked" | "push",
): Effect.fn.Return<void, Error> {
  if (!isUserExtensionEnabled(manifest)) return;
  const current = captureBackend();
  const live = realtime().state === "live";
  const accounts = yield* listAccounts();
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
    if (due) startSync(session);
  }
});

export const startCalendarSync = Effect.gen(function* () {
  yield* Effect.forkScoped(periodic("Calendar.sync", TICK_MS, syncDueCalendars("timer")));
});

export function pauseCalendars() {
  const runtime = calendarRuntime();
  runtime.reminders.generation++;
  for (const id of runtime.accounts.keys()) Effect.runFork(forgetCalendarAccount(id));
  platform().showUpcoming?.([]);
}

export const forgetCalendarAccount = Effect.fnUntraced(function* (accountId: string) {
  forgetRefusals(accountId);
  closeCalendarAccount(accountId);
  const provider = providerForAccount(accountId);
  if (provider) Effect.runFork(provider.stopWatchingEvents(accountId).pipe(Effect.ignore));
  yield* store.removeAccount(accountId);
  yield* evaluate(() => {
    for (const listener of calendarRuntime().listeners) listener(accountId);
  });
}, undisturbed);
