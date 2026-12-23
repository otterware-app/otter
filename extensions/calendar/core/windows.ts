import * as Clock from "effect/Clock";
import type { CalendarRange } from "@otter/contracts/calendar";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { calendarProvider } from "./providers/index.ts";
import { OperationFailed } from "@otter/contracts/failures";
import { calendarValue, type CalendarSyncFailure } from "./providers/provider.ts";
import { CurrentLane } from "@otter/runtime/connections/requests";
import { undisturbed } from "@otter/runtime/sql-client";
import * as store from "./calendar-store.ts";
import {
  type CalendarSession,
  calendarSession,
  calendarState,
  calendarRuntime,
  changed,
  Superseded,
} from "./session.ts";

export function calendarOf(accountId: string) {
  const calendar = calendarProvider(accountId);
  if (!calendar) throw new OperationFailed({ message: `${accountId} has no calendar.` });
  return calendar;
}

function startOfMonth(ms: number, months: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth() + months, 1).getTime();
}

const defaultWindow = (now: number) => ({
  fromMs: startOfMonth(now, -3),
  toMs: startOfMonth(now, 13),
});

// A token and its events describe the same window. Discard both if an edit or a wider
// listing overtook the request, even if the user's edit has already finished.
const protectWindow = Effect.fnUntraced(function* (session: CalendarSession, calendarId: string) {
  const state = calendarState(session, calendarId);
  const revision = state.revision;
  const before = yield* store.windowOf(session.accountId, calendarId);
  const assertActive = () => {
    session.assertActive();
    if (state.editing || state.revision !== revision) throw new Superseded();
  };
  const commit = <E>(write: Effect.Effect<void, E>) =>
    undisturbed(
      Effect.gen(function* () {
        yield* calendarValue(assertActive);
        const current = yield* store.windowOf(session.accountId, calendarId);
        if (
          current?.fromMs !== before?.fromMs ||
          current?.toMs !== before?.toMs ||
          current?.token !== before?.token
        )
          return yield* Effect.fail(new Superseded());
        yield* write;
      }),
    );
  return { assertActive, commit };
});

const listWindow = Effect.fnUntraced(function* (
  session: CalendarSession,
  calendarId: string,
  window: { fromMs: number; toMs: number },
): Effect.fn.Return<void, CalendarSyncFailure> {
  const { accountId } = session;
  const { assertActive, commit } = yield* protectWindow(session, calendarId);
  yield* calendarValue(assertActive);
  const calendar = yield* calendarValue(() => calendarOf(accountId));
  const found = yield* calendar.syncEvents(
    accountId,
    calendarId,
    {
      from: yield* calendarValue(() => new Date(window.fromMs).toISOString()),
      to: yield* calendarValue(() => new Date(window.toMs).toISOString()),
      token: null,
    },
    assertActive,
  );
  yield* commit(
    store.replaceWindow(accountId, calendarId, { ...window, token: found.token }, found.events),
  );
});

const cover = Effect.fnUntraced(function* (
  session: CalendarSession,
  calendarId: string,
  fromMs: number,
  toMs: number,
): Effect.fn.Return<boolean, CalendarSyncFailure> {
  const { accountId } = session;
  const state = calendarState(session, calendarId);
  const { covering, scope } = yield* calendarRuntime;
  for (;;) {
    yield* calendarValue(session.assertActive);
    const current = yield* store.windowOf(accountId, calendarId);
    if (current && current.fromMs <= fromMs && current.toMs >= toMs) return false;
    const pending = covering.get(state);
    if (pending) {
      yield* Fiber.await(pending);
      continue;
    }
    const base = current ?? defaultWindow(yield* Clock.currentTimeMillis);
    const wanted = {
      fromMs: fromMs < base.fromMs ? startOfMonth(fromMs, -1) : base.fromMs,
      toMs: toMs > base.toMs ? startOfMonth(toMs, 2) : base.toMs,
    };
    const lane = yield* CurrentLane;
    const load = Effect.gen(function* () {
      yield* calendarValue(session.assertActive);
      yield* listWindow(session, calendarId, wanted);
      state.failure = undefined;
      changed(session);
    }).pipe(Effect.withSpan("Calendar.cover"), Effect.provideService(CurrentLane, lane));
    const exit = yield* Fiber.await(yield* covering.start(state, load, scope));
    yield* calendarValue(session.assertActive);
    yield* exit;
    return true;
  }
});

export function noteFailure(
  session: CalendarSession,
  calendarId: string,
  error: CalendarSyncFailure,
) {
  if (error._tag === "Superseded" || !session.current()) return;
  calendarState(session, calendarId).failure = {
    kind: error._tag === "NoCalendarAccess" ? "noAccess" : "failed",
    message: error.message,
  };
}

const events = Effect.fnUntraced(function* (
  session: CalendarSession,
  calendarId: string,
  fromMs: number,
  toMs: number,
): Effect.fn.Return<CalendarRange, CalendarSyncFailure> {
  const { accountId } = session;
  yield* cover(session, calendarId, fromMs, toMs).pipe(
    Effect.catch((error) => Effect.sync(() => noteFailure(session, calendarId, error))),
  );
  yield* calendarValue(session.assertActive);
  const window = yield* store.windowOf(accountId, calendarId);
  if (!window || window.fromMs > fromMs || window.toMs < toMs) {
    const failure = calendarState(session, calendarId).failure;
    return {
      accountId,
      calendarId,
      error: failure?.kind ?? "failed",
      message: failure?.message ?? "Not synced yet.",
    };
  }
  return {
    accountId,
    calendarId,
    events: (yield* store.eventsIn(accountId, calendarId, fromMs, toMs)).filter(
      (e) => e.status !== "cancelled",
    ),
  };
});

export function eventsInRange(
  calendars: { accountId: string; calendarId: string }[],
  from: string,
  to: string,
) {
  const fromMs = Date.parse(from);
  const toMs = Date.parse(to);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs >= toMs)
    return Effect.fail(new OperationFailed({ message: "A valid calendar range is required." }));
  const requests = calendars.map(({ accountId, calendarId }) => ({
    session: calendarSession(accountId),
    calendarId,
  }));
  return Effect.forEach(
    requests,
    ({ session, calendarId }) => events(session, calendarId, fromMs, toMs),
    { concurrency: 4 },
  );
}

export const syncCalendar = Effect.fnUntraced(function* (
  session: CalendarSession,
  calendarId: string,
): Effect.fn.Return<boolean, CalendarSyncFailure> {
  const { accountId } = session;
  const today = defaultWindow(yield* Clock.currentTimeMillis);
  if (yield* cover(session, calendarId, today.fromMs, today.toMs)) return true;
  yield* calendarValue(session.assertActive);
  const window = yield* store.windowOf(accountId, calendarId);
  if (!window) return yield* Effect.fail(new Superseded());
  if (!window.token) {
    yield* listWindow(session, calendarId, window);
    return true;
  }
  const { assertActive, commit } = yield* protectWindow(session, calendarId);
  yield* calendarValue(assertActive);
  const calendar = yield* calendarValue(() => calendarOf(accountId));
  const found = yield* calendar
    .syncEvents(
      accountId,
      calendarId,
      {
        from: yield* calendarValue(() => new Date(window.fromMs).toISOString()),
        to: yield* calendarValue(() => new Date(window.toMs).toISOString()),
        token: window.token,
      },
      assertActive,
    )
    .pipe(Effect.catchTag("CalendarSyncExpired", () => Effect.succeed(null)));
  if (!found) {
    yield* commit(Effect.void);
    yield* listWindow(session, calendarId, window);
    return true;
  }
  yield* commit(
    store.applyChanges(
      accountId,
      calendarId,
      { ...window, token: found.token },
      found.events,
      found.removed,
    ),
  );
  return found.events.length > 0 || found.removed.length > 0;
});
