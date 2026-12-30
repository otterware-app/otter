import * as S from "effect/Schema";
import { attempt } from "@otter/runtime/effects";
import * as Effect from "effect/Effect";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createEvent, syncEvents, updateEvent } from "./microsoft.ts";

const graph = vi.hoisted(() => vi.fn());
vi.mock("@otter/runtime/connections/graph", async (original) => ({
  ...(await original()),
  askGraph: (schema: S.ConstraintDecoder<unknown>, ...args: unknown[]) =>
    attempt(async () => S.decodeUnknownSync(schema)(await graph(...args))),
  tellGraph: (...args: unknown[]) => attempt(() => graph(...args)),
}));

const ME = "me@contoso.test";
const sent = () => graph.mock.calls[0][2].body;

beforeEach(() => {
  graph.mockReset();
  graph.mockResolvedValue({ id: "ev1", subject: "Late weekly" });
});

describe("Outlook repeating events", () => {
  it("repeats on the day it starts in its zone, keeping the hour over DST", async () => {
    // 23:30 UTC on Sunday is 00:30 Monday in Berlin.
    await Effect.runPromise(
      createEvent(
        ME,
        {
          title: "Late weekly",
          start: "2026-11-08T23:30:00Z",
          repeat: "weekly",
          timeZone: "Europe/Berlin",
        },
        false,
      ),
    );
    expect(sent()).toMatchObject({
      start: { dateTime: "2026-11-09T00:30:00", timeZone: "Europe/Berlin" },
      end: { dateTime: "2026-11-09T01:30:00", timeZone: "Europe/Berlin" },
      recurrence: {
        pattern: { type: "weekly", daysOfWeek: ["monday"] },
        range: { type: "noEnd", startDate: "2026-11-09", recurrenceTimeZone: "Europe/Berlin" },
      },
    });
  });

  it("keeps a one-off event in UTC", async () => {
    await Effect.runPromise(
      createEvent(
        ME,
        { title: "Once", start: "2026-11-08T23:30:00Z", timeZone: "Europe/Berlin" },
        false,
      ),
    );
    expect(sent().start).toEqual({ dateTime: "2026-11-08T23:30:00", timeZone: "UTC" });
    expect(sent().recurrence).toBeUndefined();
  });
});

describe("Outlook event notifications", () => {
  it("reads its one reminder, or that it has none", async () => {
    graph.mockResolvedValueOnce({
      value: [
        { id: "a", subject: "On", isReminderOn: true, reminderMinutesBeforeStart: 30 },
        { id: "b", subject: "Off", isReminderOn: false, reminderMinutesBeforeStart: 15 },
      ],
      "@odata.deltaLink": "next",
    });
    const { events } = await Effect.runPromise(
      syncEvents(ME, "cal", {
        from: "2026-10-01T00:00:00Z",
        to: "2026-10-08T00:00:00Z",
        token: null,
      }),
    );
    expect(events.map((e) => e.reminders)).toEqual([[30], []]);
  });

  it("turns it on at the time picked, or off", async () => {
    const patched = () => graph.mock.calls.findLast((call) => call[2]?.method === "PATCH")![2].body;
    graph.mockResolvedValue({ id: "ev1", subject: "Sync" });
    await Effect.runPromise(updateEvent(ME, "ev1", { reminders: [5] }, false));
    expect(patched()).toEqual({ isReminderOn: true, reminderMinutesBeforeStart: 5 });
    await Effect.runPromise(updateEvent(ME, "ev1", { reminders: [] }, false));
    expect(patched()).toEqual({ isReminderOn: false });
  });
});

describe("what Outlook is asked to change", () => {
  const change = async (patch: Parameters<typeof updateEvent>[2], current: object = {}) => {
    graph.mockImplementation(async (_account, _path, options) =>
      options?.method === "PATCH" ? undefined : { id: "ev1", ...current },
    );
    await Effect.runPromise(updateEvent(ME, "ev1", patch, false));
    return graph.mock.calls.findLast((call) => call[2]?.method === "PATCH")![2].body;
  };
  const twoHours = {
    start: { dateTime: "2026-11-08T09:00:00" },
    end: { dateTime: "2026-11-08T11:00:00" },
  };

  it("names only what changed, an emptied field included", async () => {
    expect(await change({ title: "" })).toEqual({ subject: "" });
    expect(await change({ location: "", description: "Notes", attendees: ["a@b.test"] })).toEqual({
      location: { displayName: "" },
      body: { contentType: "text", content: "Notes" },
      attendees: [{ emailAddress: { address: "a@b.test" }, type: "required" }],
    });
    expect(await change({ videoCall: false })).toEqual({});
    expect(await change({ videoCall: true })).toEqual({
      isOnlineMeeting: true,
      onlineMeetingProvider: "teamsForBusiness",
    });
  });

  it("keeps a moved event's length", async () => {
    expect(await change({ start: "2026-11-09T09:00:00Z" }, twoHours)).toEqual({
      start: { dateTime: "2026-11-09T09:00:00", timeZone: "UTC" },
      end: { dateTime: "2026-11-09T11:00:00", timeZone: "UTC" },
    });
  });

  it("changes the end alone", async () => {
    expect(await change({ end: "2026-11-09T12:00:00Z" }, twoHours)).toEqual({
      end: { dateTime: "2026-11-09T12:00:00", timeZone: "UTC" },
    });
  });

  it("ends an all-day event a day after it starts", async () => {
    await Effect.runPromise(
      createEvent(
        ME,
        { title: "Off", start: "2026-12-31", allDay: true, timeZone: "Europe/Berlin" },
        false,
      ),
    );
    expect(sent()).toEqual({
      subject: "Off",
      isAllDay: true,
      start: { dateTime: "2026-12-31T00:00:00", timeZone: "Europe/Berlin" },
      end: { dateTime: "2027-01-01T00:00:00", timeZone: "Europe/Berlin" },
    });
  });
});

describe("Outlook's calendar delta", () => {
  const master = {
    id: "series",
    type: "seriesMaster",
    subject: "Tech Daily",
    isAllDay: false,
    isOrganizer: false,
    webLink: "https://outlook.office.com/calendar/item/series",
    organizer: { emailAddress: { address: "julian@contoso.test" } },
    responseStatus: { response: "accepted" },
    start: { dateTime: "2026-11-02T09:00:00.0000000" },
    end: { dateTime: "2026-11-02T09:15:00.0000000" },
  };
  const occurrence = (day: number) => ({
    id: `series-${day}`,
    type: "occurrence",
    seriesMasterId: "series",
    start: { dateTime: `2026-11-${day}T09:00:00.0000000` },
    end: { dateTime: `2026-11-${day}T09:15:00.0000000` },
  });
  const range = { from: "2026-11-01T00:00:00Z", to: "2026-12-01T00:00:00Z", token: null };

  it("fills a series' occurrences from it, and keeps the series out", async () => {
    graph.mockResolvedValueOnce({
      value: [master, occurrence(23), occurrence(24)],
      "@odata.deltaLink": "next",
    });
    const changes = await Effect.runPromise(syncEvents(ME, "cal", range));
    expect(changes.events.map((e) => [e.id, e.title, e.start, e.response, e.seriesId])).toEqual([
      ["series-23", "Tech Daily", "2026-11-23T09:00:00.000Z", "accepted", "series"],
      ["series-24", "Tech Daily", "2026-11-24T09:00:00.000Z", "accepted", "series"],
    ]);
    expect(changes.events[0]!.organizer).toBe("julian@contoso.test");
    expect(changes.events[0]!.htmlLink).toBeNull();
  });

  it("asks for a series the delta didn't carry, once", async () => {
    graph
      .mockResolvedValueOnce({
        value: [occurrence(23), occurrence(24)],
        "@odata.deltaLink": "next",
      })
      .mockResolvedValueOnce(master);
    const changes = await Effect.runPromise(syncEvents(ME, "cal", { ...range, token: "/delta" }));
    expect(changes.events.map((e) => e.title)).toEqual(["Tech Daily", "Tech Daily"]);
    expect(graph).toHaveBeenCalledTimes(2);
    expect(graph.mock.calls[1][1]).toMatch(/^\/me\/events\/series\?/);
  });

  it("reads the times of a later delta, which end in Z", async () => {
    const at = (time: string) => ({
      dateTime: `${time}.0000000Z`,
      timeZone: "tzone://Microsoft/Utc",
    });
    graph.mockResolvedValueOnce({
      value: [
        {
          id: "moved",
          type: "singleInstance",
          subject: "Moved",
          start: at("2026-11-23T09:00:00"),
          end: at("2026-11-23T10:30:00"),
        },
        {
          id: "off",
          type: "singleInstance",
          subject: "Off",
          isAllDay: true,
          start: at("2026-11-24T00:00:00"),
          end: at("2026-11-25T00:00:00"),
        },
        {
          ...occurrence(25),
          start: at("2026-11-25T09:00:00"),
          end: at("2026-11-25T09:15:00"),
        },
        master,
      ],
      "@odata.deltaLink": "next",
    });
    const changes = await Effect.runPromise(syncEvents(ME, "cal", { ...range, token: "/delta" }));
    expect(changes.token).toBe("next");
    expect(changes.events.map((e) => [e.id, e.start, e.end])).toEqual([
      ["moved", "2026-11-23T09:00:00.000Z", "2026-11-23T10:30:00.000Z"],
      ["off", "2026-11-24", "2026-11-25"],
      ["series-25", "2026-11-25T09:00:00.000Z", "2026-11-25T09:15:00.000Z"],
    ]);
  });

  it("fails on a time it can't read, rather than dropping the event", async () => {
    graph.mockResolvedValueOnce({
      value: [{ id: "bad", type: "singleInstance", start: { dateTime: "soon" } }],
      "@odata.deltaLink": "next",
    });
    await expect(
      Effect.runPromise(syncEvents(ME, "cal", { ...range, token: "/delta" })),
    ).rejects.toThrow("Invalid time value");
  });
});
