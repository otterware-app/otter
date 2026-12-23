import * as Data from "effect/Data";
import type { CalendarSyncFailure } from "./providers/provider.ts";
import type { CalendarWatchResponse } from "@otter/contracts/relay";
import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";

import { backendCache } from "@otter/runtime/cache";
import { broadcast } from "@otter/runtime/events";
import { jobsByKey } from "@otter/runtime/jobs";
import { serialBy } from "@otter/runtime/serial";

export class Superseded extends Data.TaggedError("Superseded")<{ message: string }> {
  constructor() {
    super({ message: "The calendar changed while the request was running." });
  }
}

type CalendarState = {
  revision: number;
  editing: number;
  writes: ReturnType<typeof serialBy<string>>;
  failure?: { kind: "noAccess" | "failed"; message: string };
};

export type CalendarSession = {
  accountId: string;
  current(): boolean;
  assertActive(): void;
  calendars: Map<string, CalendarState>;
  reminders: Map<string, Fiber.Fiber<void>>;
  lastSyncAt: number;
  rerun: boolean;
  pushed: boolean;
  target?: CalendarWatchResponse;
  pending?: Fiber.Fiber<void>;
};

export const calendarRuntime = backendCache(() => ({
  stopped: false,
  accounts: new Map<string, CalendarSession>(),
  reminders: {
    generation: 0,
    owner: undefined as string | undefined,
    fired: new Map<string, number>(),
  },
  running: jobsByKey<CalendarSession>(),
  covering: jobsByKey<CalendarState, void, CalendarSyncFailure>(),
  listeners: new Set<(accountId: string) => void>(),
  turnedOff: new Set<string>(),
}));

export function calendarSession(accountId: string): CalendarSession {
  const runtime = calendarRuntime();
  const prior = runtime.accounts.get(accountId);
  if (prior) return prior;
  const session: CalendarSession = {
    accountId,
    current: () => !runtime.stopped && calendarRuntime().accounts.get(accountId) === session,
    assertActive: () => {
      if (!session.current()) throw new Superseded();
    },
    calendars: new Map(),
    reminders: new Map(),
    lastSyncAt: 0,
    rerun: false,
    pushed: false,
  };
  runtime.accounts.set(accountId, session);
  return session;
}

export function calendarState(session: CalendarSession, calendarId: string) {
  let state = session.calendars.get(calendarId);
  if (!state) {
    state = { revision: 0, editing: 0, writes: serialBy<string>() };
    session.calendars.set(calendarId, state);
  }
  return state;
}

export function changed(session: CalendarSession) {
  if (!session.current()) return;
  const { accountId } = session;
  broadcast("calendar:changed", { accountId });
  for (const listener of calendarRuntime().listeners) listener(accountId);
}

export function clearReminders(session: CalendarSession) {
  for (const timer of session.reminders.values()) timer.interruptUnsafe();
  session.reminders.clear();
}

export function closeCalendarAccount(accountId: string) {
  const runtime = calendarRuntime();
  // A reminder check may still be loading the mailbox list before a session exists.
  runtime.reminders.generation++;
  const session = runtime.accounts.get(accountId);
  if (!session) return;
  runtime.accounts.delete(accountId);
  clearReminders(session);
  session.pending?.interruptUnsafe();
  runtime.running.get(session)?.interruptUnsafe();
  for (const state of session.calendars.values()) runtime.covering.get(state)?.interruptUnsafe();
}

export function openCalendarSync() {
  const runtime = calendarRuntime();
  runtime.stopped = false;
  return Effect.gen(function* () {
    runtime.stopped = true;
    runtime.reminders.generation++;
    runtime.reminders.fired.clear();
    for (const session of runtime.accounts.values()) {
      clearReminders(session);
      session.pending?.interruptUnsafe();
    }
    runtime.running.cancelAll();
    runtime.covering.cancelAll();
    yield* Effect.all([runtime.running.settled, runtime.covering.settled], { discard: true });
    runtime.accounts.clear();
    runtime.listeners.clear();
    runtime.turnedOff.clear();
  });
}
