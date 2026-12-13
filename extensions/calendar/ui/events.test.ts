import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { calendarActions } from "./actions";
import { eventsKey, retainCalendarAccounts, type CachedRange } from "./api";
import { useCalendar, type DraftEvent } from "./calendar-store";
import { addDays, atMinute, dayKey, daysBetween, HOUR, MINUTE } from "./dates";
import { calendarKey, currentEvent, eventTimes, withTimes, type CalEvent } from "./events";
import { allDayLanes, blockPosition, HOUR_PX, layoutDay } from "./grid/layout";
import { draggedEvent, moveTimes } from "./grid/use-grid-gestures";

const { ipc, error } = vi.hoisted(() => ({ ipc: vi.fn(), error: vi.fn() }));
vi.mock("@otter/client/bridge", () => ({ ipc }));
vi.mock("@otter/client/usage", () => ({ track: vi.fn() }));
vi.mock("@otter/ui/components/toast", () => ({ toast: { error } }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const monday = new Date(2026, 2, 30);
const start = atMinute(monday, 9 * 60);
function event(fields: Partial<CalEvent> = {}): CalEvent {
  return {
    ...withTimes("work", "primary", {
      id: "shared",
      title: "Budget",
      start: new Date(start).toISOString(),
      end: new Date(start + HOUR).toISOString(),
      allDay: false,
      location: null,
      description: null,
      status: "confirmed",
      organizer: null,
      attendees: [],
      response: "needsAction",
      meetingLink: null,
      htmlLink: null,
      recurring: true,
      seriesId: "series",
      reminders: null,
    }),
    ...fields,
  };
}

const key = [...eventsKey, "test"];
const query = new QueryClient();
const actions = calendarActions(query);
const load = (...events: CalEvent[]) =>
  query.setQueryData<CachedRange>(key, { events, failed: [] });
const cached = () => query.getQueryData<CachedRange>(key)!.events;

afterEach(() => {
  query.clear();
  ipc.mockReset();
  error.mockReset();
  useCalendar.getState().select(null);
});

describe("calendar edits", () => {
  it("submits edits immediately, merges previews and ignores out-of-date replies", async () => {
    const first = deferred<CalEvent>();
    ipc.mockReturnValueOnce(first.promise).mockResolvedValueOnce(event({ title: "Current" }));
    const selected = event();
    load(selected, event({ accountId: "home" }));
    actions.update(selected, { title: "Current" }, false);
    actions.update(selected, { location: "Desk" }, true);
    expect(ipc).toHaveBeenCalledTimes(2);
    expect(ipc).toHaveBeenLastCalledWith("calendar:updateEvent", {
      accountId: "work",
      calendarId: "primary",
      eventId: "shared",
      patch: { location: "Desk" },
      notify: true,
    });
    first.resolve(event({ title: "Old" }));
    await first.promise;
    expect(cached()[0]).toMatchObject({ title: "Current", location: "Desk" });
    expect(cached()[1]).toMatchObject({ title: "Budget", location: null });
    expect(query.getQueryState(key)?.isInvalidated).toBe(true);
  });

  it("does not restore an old event over a replacement mailbox with the same IDs", async () => {
    const response = deferred<CalEvent>();
    ipc.mockReturnValueOnce(response.promise);
    const selected = event();
    load(selected);
    actions.respond(selected, "accepted");
    expect(cached()[0]?.response).toBe("accepted");
    query.clear();
    const replacement = event({ title: "Replacement" });
    load(replacement);
    response.resolve(event({ title: "Former" }));
    await response.promise;
    expect(cached()).toEqual([replacement]);
  });

  it("previews a series response only in the owning calendar", async () => {
    ipc.mockResolvedValueOnce(event());
    load(
      event(),
      event({ id: "later" }),
      event({ calendarId: "team" }),
      event({ accountId: "home" }),
    );
    actions.respond(event(), "tentative", { allEvents: true, comment: "Maybe" });
    expect(cached().map((e) => e.response)).toEqual([
      "tentative",
      "tentative",
      "needsAction",
      "needsAction",
    ]);
    expect(ipc).toHaveBeenCalledWith(
      "calendar:respondToEvent",
      expect.objectContaining({ allEvents: true, comment: "Maybe" }),
    );
  });

  it("never adds a delayed creation to unrelated ranges", async () => {
    const made = deferred<CalEvent>();
    ipc.mockReturnValueOnce(made.promise);
    const saving = actions.create(event(), { title: "Started" }, true);
    const replacement = event({ accountId: "other" });
    load(replacement);
    made.resolve(event({ id: "created" }));
    expect((await saving)?.id).toBe("created");
    expect(cached()).toEqual([replacement]);
  });

  it("uses current access even if a cached event was previously writable", () => {
    const before = event();
    expect(currentEvent(before, new Map())).toBeNull();
    const readOnly = currentEvent(before, new Map([[calendarKey(before), false]]))!;
    actions.update(readOnly, { title: "Denied" }, false);
    actions.respond(readOnly, "declined");
    actions.remove(readOnly, false);
    expect(ipc).not.toHaveBeenCalled();
  });

  it("refreshes the calendar after a failed delete without restoring over new data", async () => {
    const deletion = deferred<void>();
    ipc.mockReturnValueOnce(deletion.promise);
    load(event());
    actions.remove(event(), true);
    expect(cached()).toHaveLength(0);
    load(event({ title: "Synced" }));
    deletion.reject(new Error("offline"));
    await deletion.promise.catch(() => {});
    expect(error).toHaveBeenCalledWith("Couldn't delete the event", { description: "offline" });
    expect(cached()[0]?.title).toBe("Synced");
    expect(query.getQueryState(key)?.isInvalidated).toBe(true);
  });
});

describe("draft selection", () => {
  const draft: DraftEvent = {
    accountId: "work",
    calendarId: "primary",
    startMs: start,
    endMs: start + HOUR,
    allDay: false,
  };
  const { setDraft, select, created } = useCalendar.getState();

  it("forgets only calendars and drafts belonging to a detached mailbox", () => {
    const work = [...eventsKey, [{ accountId: "work", calendarId: "primary" }], 1, 2];
    const home = [...eventsKey, [{ accountId: "home", calendarId: "primary" }], 1, 2];
    const team = ["calendar", "team", ["work", "home"], ["teammate@example.test"], 1, 2];
    const lists = ["calendar", "lists", ["work"]];
    for (const key of [work, home, team, lists]) query.setQueryData(key, "cached");
    setDraft(draft);
    useCalendar.getState().setAgenda("work|primary");
    retainCalendarAccounts(query, [{ id: "home", signedOut: false }]);
    created(draft, event());
    expect(useCalendar.getState()).toMatchObject({ agenda: null, selection: null, draft: null });
    expect(query.getQueryData(home)).toBe("cached");
    for (const key of [work, team, lists]) expect(query.getQueryData(key)).toBeUndefined();
  });

  it("drops a pending agenda reveal when signing out", () => {
    useCalendar.getState().show(event());
    retainCalendarAccounts(query, [{ id: "work", signedOut: true }]);
    expect(useCalendar.getState()).toMatchObject({ reveal: null, target: null });
  });

  it("opens a created event only while the matching draft is still selected", () => {
    setDraft(draft);
    created(draft, event());
    expect(useCalendar.getState()).toMatchObject({
      draft: null,
      selection: { accountId: "work", calendarId: "primary", id: "shared" },
    });
  });

  it("keeps edits and replacements even when the time and mailbox match", () => {
    setDraft(draft);
    const replacement = { ...draft, guests: "new@example.test" };
    setDraft(replacement);
    created(draft, event());
    expect(useCalendar.getState().draft).toBe(replacement);
    expect(useCalendar.getState().selection).toEqual({ draft: true });
  });

  it("does not reopen a closed event or replace a new selection", () => {
    setDraft(draft);
    select(null);
    created(draft, event());
    expect(useCalendar.getState().selection).toBeNull();
    setDraft(draft);
    const next = { accountId: "home", calendarId: "primary", id: "shared" };
    select(next);
    created(draft, event());
    expect(useCalendar.getState().selection).toBe(next);
  });
});

describe("calendar grid", () => {
  it.each(["2026-03-08", "2026-03-29", "2026-10-25", "2026-11-01"])(
    "keeps local dates and hour positions on %s",
    (key) => {
      const day = new Date(key + "T00:00:00");
      const next = addDays(day, 1);
      const allDay = withTimes("work", "primary", {
        ...event(),
        allDay: true,
        start: key,
        end: dayKey(next),
      });
      expect(allDay.endMs).toBe(next.getTime());
      expect(eventTimes(allDay.startMs, allDay.endMs, true)).toEqual({
        start: key,
        end: dayKey(next),
        allDay: true,
      });
      expect(daysBetween(day, next)).toBe(1);
      const nine = atMinute(day, 9 * 60);
      expect(new Date(nine).getHours()).toBe(9);
      expect(blockPosition(day.getTime(), nine, nine + HOUR, 18)).toEqual({
        top: 9 * HOUR_PX,
        height: HOUR_PX,
      });
      const moved = moveTimes(event({ startMs: nine, endMs: nine + HOUR }), day, next, 15);
      expect(moved).toEqual({
        startMs: atMinute(next, 9 * 60 + 15),
        endMs: atMinute(next, 10 * 60 + 15),
      });
    },
  );

  it("matches the latest event when dragging but ignores removed, moved or locked events", () => {
    const before = event();
    const renamed = event({ title: "Renamed" });
    expect(draggedEvent([renamed], before)).toBe(renamed);
    expect(
      draggedEvent(
        [
          event({ calendarId: "other" }),
          event({ readOnly: true }),
          event({ startMs: start + MINUTE }),
        ],
        before,
      ),
    ).toBeUndefined();
  });

  it("shares a lane across hidden weekends and drops weekend-only bars", () => {
    const friday = addDays(monday, -3);
    const span = event({ startMs: friday.getTime(), endMs: addDays(monday, 1).getTime() });
    const weekend = event({ startMs: addDays(friday, 1).getTime(), endMs: monday.getTime() });
    expect(allDayLanes([friday, monday], [weekend, span])).toEqual({
      count: 1,
      bars: [{ event: span, from: 0, to: 2, lane: 0 }],
    });
  });

  it("lays out overlapping columns and gives an adjacent event its full width", () => {
    const a = event();
    const b = event({ startMs: start + 30 * MINUTE });
    const c = event({ startMs: start + HOUR, endMs: start + 2 * HOUR });
    const layout = layoutDay([c, b, a]);
    expect(layout.get(a)).toEqual({ col: 0, cols: 2 });
    expect(layout.get(b)).toEqual({ col: 1, cols: 2 });
    expect(layout.get(c)).toEqual({ col: 0, cols: 1 });
  });
});
