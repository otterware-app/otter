import type { CalendarRange } from "@otter/contracts/calendar";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { capabilitiesOf, findProvider } from "../mail/providers/index.ts";
import { CalendarSyncExpired, NoCalendarAccess } from "../mail/providers/provider.ts";
import { attempt } from "../runtime/effects.ts";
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
  const calendar = capabilitiesOf(accountId)?.calendar ? findProvider(accountId)?.calendar : null;
  if (!calendar) throw new Error(`${accountId} has no calendar.`);
  return calendar;
}

function startOfMonth(ms: number, months: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth() + months, 1).getTime();
}

const defaultWindow = (now = Date.now()) => ({
  fromMs: startOfMonth(now, -3),
  toMs: startOfMonth(now, 13),
});

// A token and its events describe the same window. Discard both if an edit or a wider
// listing overtook the request, even if the user's edit has already finished.
function protectWindow(session: CalendarSession, calendarId: string) {
  const state = calendarState(session, calendarId);
  const revision = state.revision;
  const before = store.windowOf(session.accountId, calendarId);
  return () => {
    session.assertActive();
    if (state.editing || state.revision !== revision) throw new Superseded();
    const current = store.windowOf(session.accountId, calendarId);
    if (
      current?.fromMs !== before?.fromMs ||
      current?.toMs !== before?.toMs ||
      current?.token !== before?.token
    )
      throw new Superseded();
  };
}

async function listWindow(
  session: CalendarSession,
  calendarId: string,
  window: { fromMs: number; toMs: number },
): Promise<void> {
  const { accountId } = session;
  const check = protectWindow(session, calendarId);
  check();
  const found = await calendarOf(accountId).syncEvents(
    accountId,
    calendarId,
    {
      from: new Date(window.fromMs).toISOString(),
      to: new Date(window.toMs).toISOString(),
      token: null,
    },
    check,
  );
  check();
  store.replaceWindow(accountId, calendarId, { ...window, token: found.token }, found.events);
}

async function cover(
  session: CalendarSession,
  calendarId: string,
  fromMs: number,
  toMs: number,
): Promise<boolean> {
  const { accountId } = session;
  const state = calendarState(session, calendarId);
  const { covering } = calendarRuntime();
  for (;;) {
    session.assertActive();
    const current = store.windowOf(accountId, calendarId);
    if (current && current.fromMs <= fromMs && current.toMs >= toMs) return false;
    const pending = covering.get(state);
    if (pending) {
      await Effect.runPromise(Fiber.await(pending));
      continue;
    }
    const base = current ?? defaultWindow();
    const wanted = {
      fromMs: fromMs < base.fromMs ? startOfMonth(fromMs, -1) : base.fromMs,
      toMs: toMs > base.toMs ? startOfMonth(toMs, 2) : base.toMs,
    };
    const load = attempt(async () => {
      session.assertActive();
      await listWindow(session, calendarId, wanted);
      state.failure = undefined;
      changed(session);
    }).pipe(Effect.withSpan("Calendar.cover"));
    await Effect.runPromise(Fiber.join(covering.start(state, load)));
    return true;
  }
}

export function noteFailure(session: CalendarSession, calendarId: string, error: unknown) {
  if (error instanceof Superseded || !session.current()) return;
  calendarState(session, calendarId).failure = {
    kind: error instanceof NoCalendarAccess ? "noAccess" : "failed",
    message: error instanceof Error ? error.message : String(error),
  };
}

async function events(
  session: CalendarSession,
  calendarId: string,
  fromMs: number,
  toMs: number,
): Promise<CalendarRange> {
  const { accountId } = session;
  try {
    await cover(session, calendarId, fromMs, toMs);
  } catch (error) {
    noteFailure(session, calendarId, error);
  }
  session.assertActive();
  const window = store.windowOf(accountId, calendarId);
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
    events: store
      .eventsIn(accountId, calendarId, fromMs, toMs)
      .filter((e) => e.status !== "cancelled"),
  };
}

export function eventsInRange(
  calendars: { accountId: string; calendarId: string }[],
  from: string,
  to: string,
) {
  const fromMs = Date.parse(from);
  const toMs = Date.parse(to);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || fromMs >= toMs)
    return Effect.fail(new Error("A valid calendar range is required."));
  const requests = calendars.map(({ accountId, calendarId }) => ({
    session: calendarSession(accountId),
    calendarId,
  }));
  return Effect.forEach(
    requests,
    ({ session, calendarId }) => attempt(() => events(session, calendarId, fromMs, toMs)),
    { concurrency: 4 },
  );
}

export async function syncCalendar(session: CalendarSession, calendarId: string): Promise<boolean> {
  const { accountId } = session;
  const today = defaultWindow();
  if (await cover(session, calendarId, today.fromMs, today.toMs)) return true;
  session.assertActive();
  const window = store.windowOf(accountId, calendarId);
  if (!window) throw new Superseded();
  if (!window.token) {
    await listWindow(session, calendarId, window);
    return true;
  }
  const check = protectWindow(session, calendarId);
  check();
  let found;
  try {
    found = await calendarOf(accountId).syncEvents(
      accountId,
      calendarId,
      {
        from: new Date(window.fromMs).toISOString(),
        to: new Date(window.toMs).toISOString(),
        token: window.token,
      },
      check,
    );
  } catch (error) {
    if (!(error instanceof CalendarSyncExpired)) throw error;
    check();
    await listWindow(session, calendarId, window);
    return true;
  }
  check();
  store.applyChanges(
    accountId,
    calendarId,
    { ...window, token: found.token },
    found.events,
    found.removed,
  );
  return found.events.length > 0 || found.removed.length > 0;
}
