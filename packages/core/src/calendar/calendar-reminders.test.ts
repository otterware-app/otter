import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { CalendarEvent } from "../mail/providers/provider.ts";

const notify = vi.fn();
const showUpcoming = vi.fn();
let events: CalendarEvent[] = [];
let shared: CalendarEvent[] = [];
let shown: Record<string, boolean> = {};
let reminders = true;

vi.mock("../runtime/platform.ts", () => ({ platform: () => ({ notify, showUpcoming }) }));
vi.mock("../preferences/settings-store.ts", () => ({
  getSettings: async () => ({ calendarReminders: reminders }),
  onSettingsChanged: () => {},
}));
vi.mock("../mail/accounts/account-store.ts", () => ({
  listAccounts: async () => [{ id: "me@work.com", email: "me@work.com", name: "work" }],
}));
vi.mock("../mail/sync/notifier.ts", () => ({ accountLabel: (a: { name: string }) => a.name }));
vi.mock("../mail/providers/index.ts", () => ({ capabilitiesOf: () => ({ calendar: true }) }));
vi.mock("./calendar-sync.ts", () => ({
  onCalendarChanged: () => {},
  turnedOffCalendars: () => new Set(),
}));
vi.mock("../preferences/preferences.ts", () => ({
  getUiPreferences: async () => ({ "calendar:shown": JSON.stringify(shown) }),
  onUiPreferencesChanged: () => () => {},
}));
vi.mock("./calendar-store.ts", async (original) => ({
  timesOf: (await original<typeof import("./calendar-store.ts")>()).timesOf,
  getList: () => ({
    calendars: [
      { id: "primary", hiddenByDefault: false, owned: true, reminders: [10] },
      { id: "colleague", hiddenByDefault: false, owned: false, reminders: [10] },
      { id: "holidays", hiddenByDefault: true, owned: true, reminders: [10] },
    ],
    syncedAt: 0,
  }),
  eventsIn: (_: string, calendarId: string) =>
    calendarId === "holidays"
      ? [event("Holiday", 12)]
      : calendarId === "colleague"
        ? shared
        : events,
}));

const { checkReminders, whenText } = await import("./calendar-reminders.ts");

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
    await checkReminders(NOW);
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

    await checkReminders(Date.now());
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("says nothing with reminders off", async () => {
    vi.useFakeTimers({ now: NOW });
    reminders = false;
    events = [event("Review", 5)];
    await checkReminders(NOW);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(notify).not.toHaveBeenCalled();
  });

  it("reminds only of your own calendars' events, not a colleague's shared with you", async () => {
    vi.useFakeTimers({ now: NOW });
    shared = [event("Their 1:1", 12)];
    await checkReminders(NOW);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(notify).not.toHaveBeenCalled();
  });

  it("follows what the Calendar turned on and off", async () => {
    vi.useFakeTimers({ now: NOW });
    events = [event("Retro", 12)];
    shown = { "me@work.com|primary": false, "me@work.com|holidays": true };
    await checkReminders(NOW);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ subtitle: "Holiday" }));
  });

  it("says nothing of a mailbox whose group is hidden", async () => {
    vi.useFakeTimers({ now: NOW });
    events = [event("Planning", 12)];
    shown = { "group:me@work.com": false };
    await checkReminders(NOW);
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
      await checkReminders(Date.now());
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
    await checkReminders(NOW);
    await vi.advanceTimersByTimeAsync(0);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ body: "In 4 minutes" }));
    await checkReminders(Date.now());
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
    await checkReminders(now);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ subtitle: "Offsite", body: "Tomorrow" }),
    );
  });
  it("says nothing of reminders the computer slept through", async () => {
    vi.useFakeTimers({ now: NOW });
    events = [event("Board", 12, { reminders: [10, 8] })];
    await checkReminders(NOW);
    vi.setSystemTime(NOW + 30 * 60_000);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(notify).not.toHaveBeenCalled();
  });

  it("reminds at the start of a meeting that began a moment ago, once", async () => {
    vi.useFakeTimers({ now: NOW });
    events = [event("Kickoff", -2, { reminders: [0] })];
    await checkReminders(NOW);
    await vi.advanceTimersByTimeAsync(0);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ body: "Started 2 minutes ago" }));
    await checkReminders(NOW + 30_000);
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
    await checkReminders(NOW);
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
