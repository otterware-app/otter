import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { CalendarEvent } from "./providers/provider.ts";

import { bindAccountEvents } from "@otter/runtime/account-copy";
import { forgetBackendCaches } from "@otter/runtime/cache";
import { closeMailbox, mailboxSession } from "@otter/runtime/connections/session";
import { answering, gate } from "@otter/runtime/testing";
import { calendarSession, closeCalendarAccount } from "./session.ts";

const notify = vi.fn();
const showUpcoming = vi.fn();
let events: CalendarEvent[] = [];
let shared: CalendarEvent[] = [];
let shown: Record<string, boolean> = {};
let reminders = true;
const account = { id: "me@work.com", email: "me@work.com", name: "work" };
const accounts = vi.fn(async () => [account]);
const preferences = vi.fn(async () => ({ "calendar:shown": JSON.stringify(shown) }));
type SettingsListener = (settings: object, patch: { calendarReminders: boolean }) => void;
let changeSettings: SettingsListener | undefined;
let changeCalendar: ((id: string) => void) | undefined;
let changePreferences: ((ui: Record<string, string>) => void) | undefined;

vi.mock("@otter/runtime/platform", () => ({ platform: () => ({ notify, showUpcoming }) }));
vi.mock("@otter/runtime/preferences/settings-store", () => ({
  readSettings: Effect.sync(() => ({ calendarReminders: reminders })),
  onSettingsChanged: (listener: SettingsListener) => {
    changeSettings = listener;
    return () => {
      changeSettings = undefined;
    };
  },
}));
vi.mock("@otter/runtime/connections/account-store", () => ({
  listAccounts: answering(accounts),
  accountLabel: (a: { name: string }) => a.name,
}));

vi.mock("./providers/index.ts", () => ({ calendarProvider: () => ({}) }));
vi.mock("./calendar-sync.ts", () => ({
  onCalendarChanged: (listener: (id: string) => void) => {
    changeCalendar = listener;
    return () => {
      changeCalendar = undefined;
    };
  },
  turnedOffCalendars: () => new Set(),
}));
vi.mock("@otter/runtime/preferences/preferences", () => ({
  readUiPreferences: answering(preferences),
  onUiPreferencesChanged: (listener: (ui: Record<string, string>) => void) => {
    changePreferences = listener;
    return () => {
      changePreferences = undefined;
    };
  },
}));
vi.mock("./calendar-store.ts", async (original) => ({
  timesOf: (await original<typeof import("./calendar-store.ts")>()).timesOf,
  getList: () =>
    Effect.succeed({
      calendars: [
        { id: "primary", hiddenByDefault: false, owned: true, reminders: [10] },
        { id: "colleague", hiddenByDefault: false, owned: false, reminders: [10] },
        { id: "holidays", hiddenByDefault: true, owned: true, reminders: [10] },
      ],
      syncedAt: 0,
    }),
  eventsIn: (_: string, calendarId: string) =>
    Effect.sync(() =>
      calendarId === "holidays"
        ? [event("Holiday", 12)]
        : calendarId === "colleague"
          ? shared
          : events,
    ),
}));

const { checkReminders, startCalendarReminders, whenText } =
  await import("./calendar-reminders.ts");

const NOW = Date.parse("2026-11-23T09:00:00Z");
const event = (title: string, inMinutes: number, extra: Partial<CalendarEvent> = {}) =>
  ({
    id: title,
    title,
    start: new Date(NOW + inMinutes * 60_000).toISOString(),
    end: new Date(NOW + (inMinutes + 30) * 60_000).toISOString(),
    allDay: false,
    location: null,
    status: "confirmed",
    response: "accepted",
    meetingLink: null,
    reminders: null,
    ...extra,
  }) as CalendarEvent;

afterEach(() => {
  forgetBackendCaches();
  accounts.mockReset();
  preferences.mockReset();
  notify.mockReset();
  showUpcoming.mockReset();
  events = [];
  shared = [];
  shown = {};
  reminders = true;
  vi.useRealTimers();
});

describe("calendar reminders", () => {
  it("reminds 10 minutes before, once, for events you're going to", async () => {
    vi.useFakeTimers({ now: NOW });
    events = [
      event("Standup", 12, { location: "Room 4" }),
      event("Declined", 12, { response: "declined" }),
      event("Off site", 12, { allDay: true }),
    ];
    await Effect.runPromise(checkReminders(NOW));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(notify).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({
      category: "calendar",
      title: "Calendar · work",
      subtitle: "Standup",
      body: "In 10 minutes · Room 4",
      event: {
        accountId: "me@work.com",
        calendarId: "primary",
        id: "Standup",
        startMs: NOW + 12 * 60_000,
      },
    });

    await Effect.runPromise(checkReminders(Date.now()));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("says nothing with reminders off", async () => {
    vi.useFakeTimers({ now: NOW });
    reminders = false;
    events = [event("Review", 5)];
    await Effect.runPromise(checkReminders(NOW));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(notify).not.toHaveBeenCalled();
  });

  it("reminds only of your own calendars' events, not a colleague's shared with you", async () => {
    vi.useFakeTimers({ now: NOW });
    shared = [event("Their 1:1", 12)];
    await Effect.runPromise(checkReminders(NOW));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(notify).not.toHaveBeenCalled();
  });

  it("follows what the Calendar turned on and off", async () => {
    vi.useFakeTimers({ now: NOW });
    events = [event("Retro", 12)];
    shown = { "me@work.com|primary": false, "me@work.com|holidays": true };
    await Effect.runPromise(checkReminders(NOW));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ subtitle: "Holiday" }));
  });

  it("says nothing of a mailbox whose group is hidden", async () => {
    vi.useFakeTimers({ now: NOW });
    events = [event("Planning", 12)];
    shown = { "group:me@work.com": false };
    await Effect.runPromise(checkReminders(NOW));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(notify).not.toHaveBeenCalled();
  });

  it("reminds when each event says, and offers to join its call", async () => {
    vi.useFakeTimers({ now: NOW });
    events = [
      event("Interview", 40, { reminders: [30, 5], meetingLink: "https://meet.google.com/abc" }),
      event("Quiet", 12, { reminders: [] }),
    ];
    // As the app checks: every five minutes.
    const check = async () => {
      await Effect.runPromise(checkReminders(Date.now()));
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    };
    await check();
    await check();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenLastCalledWith(
      expect.objectContaining({
        subtitle: "Interview",
        body: "In 30 minutes",
        join: "https://meet.google.com/abc",
      }),
    );
    for (let i = 0; i < 6; i++) await check();
    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify).toHaveBeenLastCalledWith(expect.objectContaining({ body: "In 5 minutes" }));
  });

  it("shows only the latest of the reminders it missed", async () => {
    vi.useFakeTimers({ now: NOW });
    events = [event("Sync", 4, { reminders: [10, 5] })];
    await Effect.runPromise(checkReminders(NOW));
    await vi.advanceTimersByTimeAsync(0);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ body: "In 4 minutes" }));
    await Effect.runPromise(checkReminders(Date.now()));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("reminds of all-day events only when they say so", async () => {
    const day = new Date(NOW);
    day.setHours(0, 0, 0, 0);
    day.setDate(day.getDate() + 1);
    const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
    // The day before at 9:00 (900 minutes before its midnight), two minutes from now.
    const now = day.getTime() - 900 * 60_000 - 2 * 60_000;
    vi.useFakeTimers({ now });
    const allDay = { allDay: true, start: date, end: date };
    events = [event("Offsite", 0, { ...allDay, reminders: [900] }), event("Holiday", 0, allDay)];
    await Effect.runPromise(checkReminders(now));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ subtitle: "Offsite", body: "Tomorrow" }),
    );
  });
  it("says nothing of reminders the computer slept through", async () => {
    vi.useFakeTimers({ now: NOW });
    events = [event("Board", 12, { reminders: [10, 8] })];
    await Effect.runPromise(checkReminders(NOW));
    vi.setSystemTime(NOW + 30 * 60_000);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(notify).not.toHaveBeenCalled();
  });

  it("reminds at the start of a meeting that began a moment ago, once", async () => {
    vi.useFakeTimers({ now: NOW });
    events = [event("Kickoff", -2, { reminders: [0] })];
    await Effect.runPromise(checkReminders(NOW));
    await vi.advanceTimersByTimeAsync(0);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ body: "Started 2 minutes ago" }));
    await Effect.runPromise(checkReminders(NOW + 30_000));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(notify).toHaveBeenCalledTimes(1);
  });
  it("tells the menu bar today's and tomorrow's timed events, reminders on or off", async () => {
    vi.useFakeTimers({ now: NOW });
    reminders = false;
    events = [
      event("Retro", 120, { meetingLink: "https://meet.google.com/abc" }),
      event("Standup", 30),
      event("Declined", 60, { response: "declined" }),
      event("Next week", 7 * 24 * 60),
    ];
    await Effect.runPromise(checkReminders(NOW));
    expect(showUpcoming).toHaveBeenCalledWith([
      expect.objectContaining({ title: "Standup", meetingLink: null }),
      expect.objectContaining({
        title: "Retro",
        meetingLink: "https://meet.google.com/abc",
        ref: expect.objectContaining({ calendarId: "primary", id: "Retro" }),
      }),
    ]);
    expect(notify).not.toHaveBeenCalled();
  });
});

function pause<T>(result: T) {
  const started = gate(),
    release = gate();
  return {
    read: async () => {
      started.resolve();
      await release.promise;
      return result;
    },
    started: started.promise,
    resume: release.resolve,
  };
}

function withReminders(test: () => Promise<void>) {
  return Effect.runPromise(
    Effect.scoped(Effect.andThen(startCalendarReminders, Effect.promise(test))),
  );
}

describe("reminder ownership", () => {
  it("does not clear replacement timers when an interrupted account read returns", async () => {
    vi.useFakeTimers({ now: NOW });
    const old = pause([]);
    accounts.mockImplementationOnce(old.read);
    const previous = Effect.runFork(checkReminders(NOW));
    await old.started;
    previous.interruptUnsafe();
    forgetBackendCaches();
    events = [event("Replacement", 12)];
    await Effect.runPromise(checkReminders(NOW));
    old.resume();
    await Effect.runPromise(Fiber.await(previous));
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(showUpcoming).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ subtitle: "Replacement" }));
  });

  it("ignores an older visibility read after a later check disabled reminders", async () => {
    vi.useFakeTimers({ now: NOW });
    events = [event("Before", 12)];
    const old = pause({ "calendar:shown": "{}" });
    preferences.mockImplementationOnce(old.read);
    const previous = Effect.runPromise(checkReminders(NOW));
    await old.started;
    reminders = false;
    shown = { "group:me@work.com": false };
    await Effect.runPromise(checkReminders(NOW));
    old.resume();
    await previous;
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(showUpcoming).toHaveBeenCalledExactlyOnceWith([]);
    expect(notify).not.toHaveBeenCalled();
  });

  it.each(["calendar", "mailbox", "owner", "backend"])(
    "does not fire after replacing the %s",
    async (kind) => {
      vi.useFakeTimers({ now: NOW });
      calendarSession(account.id);
      mailboxSession(account.id);
      events = [event("Previous " + kind, 12)];
      await Effect.runPromise(checkReminders(NOW));
      if (kind === "calendar") closeCalendarAccount(account.id);
      if (kind === "mailbox") await Effect.runPromise(closeMailbox(account.id));
      if (kind === "owner") bindAccountEvents("next");
      if (kind === "backend") forgetBackendCaches();
      calendarSession(account.id);
      mailboxSession(account.id);
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      expect(notify).not.toHaveBeenCalled();
    },
  );

  it("discards a delayed roster if the account was removed while loading", async () => {
    vi.useFakeTimers({ now: NOW });
    events = [event("Private", 12)];
    const old = pause([account]);
    accounts.mockImplementationOnce(old.read);
    const checking = Effect.runPromise(checkReminders(NOW));
    await old.started;
    closeCalendarAccount(account.id);
    calendarSession(account.id);
    old.resume();
    await checking;
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(notify).not.toHaveBeenCalled();
    expect(showUpcoming).not.toHaveBeenCalled();
  });

  it("shares a notice across mailboxes, but not across backend lifetimes", async () => {
    vi.useFakeTimers({ now: NOW });
    events = [event("Weekly", 12)];
    for (const count of [1, 2]) {
      accounts.mockResolvedValueOnce([account, { ...account, id: "other@example.test" }]);
      await Effect.runPromise(checkReminders(Date.now()));
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      expect(notify).toHaveBeenCalledTimes(count);
      forgetBackendCaches();
    }
  });

  it("keeps a notice across a reconnect and forgets it on an account switch", async () => {
    vi.useFakeTimers({ now: NOW });
    events = [event("Standup", 12)];
    for (const [owner, count] of [
      ["first", 1],
      ["first", 1],
      ["second", 2],
    ] as const) {
      bindAccountEvents(owner);
      await Effect.runPromise(checkReminders(Date.now()));
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      expect(notify).toHaveBeenCalledTimes(count);
    }
  });

  it("retains the original reminder time when a local read takes time", async () => {
    vi.useFakeTimers({ now: NOW });
    const slow = pause({ "calendar:shown": "{}" });
    preferences.mockImplementationOnce(slow.read);
    events = [event("Starts on time", 12)];
    const checking = Effect.runPromise(checkReminders(NOW));
    await slow.started;
    await vi.advanceTimersByTimeAsync(90_000);
    slow.resume();
    await checking;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(notify).toHaveBeenCalledOnce();
  });

  it("replaces a pending calendar refresh when its group is hidden", async () => {
    vi.useFakeTimers({ now: NOW });
    events = [event("Private", 12)];
    await withReminders(async () => {
      await vi.advanceTimersByTimeAsync(1);
      expect(showUpcoming).toHaveBeenCalledOnce();
      changeCalendar!(account.id);
      await vi.advanceTimersByTimeAsync(500);
      shown = { "group:me@work.com": false };
      changePreferences!({ "calendar:shown": JSON.stringify(shown) });
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      expect(notify).not.toHaveBeenCalled();
      expect(showUpcoming).toHaveBeenCalledTimes(2);
      expect(showUpcoming).toHaveBeenLastCalledWith([]);
    });
    expect(changeCalendar).toBeUndefined();
    expect(changePreferences).toBeUndefined();
  });

  it("lets a settings change supersede the periodic check and releases its timers on shutdown", async () => {
    vi.useFakeTimers({ now: NOW });
    events = [event("Review", 12)];
    const old = pause({ "calendar:shown": "{}" });
    preferences.mockImplementationOnce(old.read);
    await withReminders(async () => {
      await vi.advanceTimersByTimeAsync(1);
      await old.started;
      reminders = false;
      changeSettings!({}, { calendarReminders: false });
      await vi.advanceTimersByTimeAsync(1);
      old.resume();
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      expect(notify).not.toHaveBeenCalled();
      expect(showUpcoming).toHaveBeenCalledOnce();
      events = [event("After shutdown", 14)];
      reminders = true;
      changeSettings!({}, { calendarReminders: true });
      await vi.advanceTimersByTimeAsync(1);
      expect(showUpcoming).toHaveBeenCalledTimes(2);
    });
    expect(changeSettings).toBeUndefined();
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(notify).not.toHaveBeenCalled();
    expect(showUpcoming).toHaveBeenCalledTimes(2);
  });
});

describe("whenText", () => {
  it("counts minutes, then names the day", () => {
    const now = new Date(2026, 10, 23, 9, 0).getTime();
    expect(whenText(now + 20_000, false, now)).toBe("Now");
    expect(whenText(now + 60_000, false, now)).toBe("In 1 minute");
    expect(whenText(now + 45 * 60_000, false, now)).toBe("In 45 minutes");
    expect(whenText(now + 5 * 3_600_000, false, now)).toMatch(/^Today at /);
    expect(whenText(now + 24 * 3_600_000, false, now)).toMatch(/^Tomorrow at /);
  });
});
