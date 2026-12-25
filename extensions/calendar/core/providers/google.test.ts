import { setTestHttpClient, testHttpClient } from "@otter/runtime/testing";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/testing";
import { createEvent, listCalendars, listEvents, respondToEvent, updateEvent } from "./google.ts";

const ME = "me@example.com";

type Call = {
  contentType: string | null;
  method: string;
  url: URL;
  body: Record<string, unknown> | null;
};
let calls: Call[];
let replies: { status?: number; body: unknown }[];

beforeEach(() => {
  calls = [];
  replies = [];
  setTestHost({
    google: { getAccessToken: () => Effect.succeed("token") },
  } as unknown as Platform);
  setTestHttpClient(
    testHttpClient(async (url, init = {}) => {
      calls.push({
        contentType: new Headers(init.headers).get("content-type"),
        method: init.method ?? "GET",
        url: new URL(String(url)),
        body: init.body ? JSON.parse(String(init.body)) : null,
      });
      const reply = replies.shift() ?? { body: {} };
      return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
    }),
  );
});

afterEach(() => {
  setTestHttpClient();
});

const event = {
  id: "ev1",
  summary: "Standup",
  start: { dateTime: "2026-10-01T09:00:00Z" },
  end: { dateTime: "2026-10-01T09:30:00Z" },
  organizer: { email: "ada@example.com" },
  attendees: [
    { email: "ada@example.com", responseStatus: "accepted" },
    { email: ME, self: true, responseStatus: "needsAction" },
  ],
  conferenceData: { entryPoints: [{ entryPointType: "video", uri: "https://meet.google.com/x" }] },
};

describe("Google Calendar events", () => {
  it("refreshes an expired token once and retries", async () => {
    const tokens: { forceRefresh?: boolean }[] = [];
    setTestHost({
      google: {
        getAccessToken: (_: string, opts: { forceRefresh?: boolean } = {}) =>
          Effect.sync(() => {
            tokens.push(opts);
            return "token";
          }),
      },
    } as unknown as Platform);
    replies.push({ status: 401, body: {} }, { body: { items: [event] } });
    const read = await Effect.runPromise(
      listEvents(ME, {
        from: "2026-10-01T00:00:00Z",
        to: "2026-10-08T00:00:00Z",
        limit: 50,
      }),
    );
    expect(calls).toHaveLength(2);
    expect(tokens).toContainEqual({ forceRefresh: true });
    expect(read).toHaveLength(1);
  });

  it("gives up when the refreshed token is refused too", async () => {
    replies.push({ status: 401, body: {} }, { status: 401, body: {} });
    await expect(
      Effect.runPromise(
        listEvents(ME, { from: "2026-10-01T00:00:00Z", to: "2026-10-08T00:00:00Z", limit: 50 }),
      ),
    ).rejects.toThrow("Calendar API error: 401");
    expect(calls).toHaveLength(2);
  });

  it("reads events as the tools show them", async () => {
    replies.push({ body: { items: [event] } });
    const [read] = await Effect.runPromise(
      listEvents(ME, {
        from: "2026-10-01T00:00:00Z",
        to: "2026-10-08T00:00:00Z",
        query: "standup",
        limit: 50,
      }),
    );
    const url = calls[0].url;
    expect(url.pathname).toBe("/calendar/v3/calendars/primary/events");
    expect(url.searchParams.get("singleEvents")).toBe("true");
    expect(url.searchParams.get("q")).toBe("standup");
    expect(read).toMatchObject({
      id: "ev1",
      title: "Standup",
      allDay: false,
      organizer: "ada@example.com",
      response: "needsAction",
      meetingLink: "https://meet.google.com/x",
    });
  });

  it("creates an hour-long event with a video call, telling attendees", async () => {
    replies.push({ body: event });
    await Effect.runPromise(
      createEvent(
        ME,
        {
          title: "Review",
          start: "2026-10-02T14:00:00Z",
          timeZone: "Europe/Paris",
          attendees: ["ada@example.com"],
          videoCall: true,
        },
        true,
      ),
    );
    expect(calls[0].contentType).toBe("application/json");
    const { method, url, body } = calls[0];
    expect(method).toBe("POST");
    expect(url.searchParams.get("sendUpdates")).toBe("all");
    expect(url.searchParams.get("conferenceDataVersion")).toBe("1");
    expect(body).toMatchObject({
      summary: "Review",
      start: { dateTime: "2026-10-02T14:00:00.000Z", timeZone: "Europe/Paris" },
      end: { dateTime: "2026-10-02T15:00:00.000Z", timeZone: "Europe/Paris" },
      attendees: [{ email: "ada@example.com" }],
      conferenceData: { createRequest: { conferenceSolutionKey: { type: "hangoutsMeet" } } },
    });
  });

  it("takes Google Meet off an event", async () => {
    replies.push({ body: event });
    await Effect.runPromise(updateEvent(ME, "ev1", { videoCall: false }, false));
    expect(calls[0].method).toBe("PATCH");
    expect(calls[0].url.searchParams.get("conferenceDataVersion")).toBe("1");
    expect(calls[0].body).toEqual({ conferenceData: null });
  });

  it("reads an event's pop-up notifications, or that it takes its calendar's", async () => {
    replies.push({
      body: {
        items: [
          event,
          {
            ...event,
            id: "ev2",
            reminders: {
              useDefault: false,
              overrides: [
                { method: "email", minutes: 60 },
                { method: "popup", minutes: 30 },
                { method: "popup", minutes: 5 },
              ],
            },
          },
        ],
      },
    });
    replies.push({
      body: {
        items: [
          {
            id: ME,
            primary: true,
            accessRole: "owner",
            defaultReminders: [{ method: "popup", minutes: 10 }],
          },
        ],
      },
    });
    const [usual, own] = await Effect.runPromise(
      listEvents(ME, {
        from: "2026-10-01T00:00:00Z",
        to: "2026-10-08T00:00:00Z",
        limit: 5,
      }),
    );
    expect(usual.reminders).toBeNull();
    expect(own.reminders).toEqual([5, 30]);
    const [calendar] = await Effect.runPromise(listCalendars(ME));
    expect(calendar).toMatchObject({ reminders: [10], reminderLimit: 5 });
  });

  it("sets an event's own notifications as pop-ups, keeping its email ones, without telling guests", async () => {
    replies.push({ body: { ...event, reminders: { useDefault: true } } });
    replies.push({
      body: {
        defaultReminders: [
          { method: "popup", minutes: 10 },
          { method: "email", minutes: 30, extra: { policy: "keep" } },
        ],
      },
    });
    replies.push({ body: event });
    await Effect.runPromise(updateEvent(ME, "ev1", { reminders: [0, 15] }, false));
    expect(calls[1].url.pathname).toBe("/calendar/v3/users/me/calendarList/primary");
    const patch = calls[2];
    expect(patch.method).toBe("PATCH");
    expect(patch.url.searchParams.get("sendUpdates")).toBe("none");
    expect(patch.body).toEqual({
      reminders: {
        useDefault: false,
        overrides: [
          { method: "popup", minutes: 0 },
          { method: "popup", minutes: 15 },
          { method: "email", minutes: 30, extra: { policy: "keep" } },
        ],
      },
    });
  });

  it("finds a Teams or Zoom link in an invitation from another calendar", async () => {
    const teams = "https://teams.microsoft.com/l/meetup-join/19%3ameeting_x%40thread.v2/0?a=1&b=2";
    replies.push({
      body: {
        items: [
          {
            ...event,
            hangoutLink: undefined,
            conferenceData: undefined,
            description: `<p>Join: <a href="${teams.replace("&", "&amp;")}">Click here</a></p>`,
          },
          {
            ...event,
            id: "ev2",
            hangoutLink: undefined,
            conferenceData: undefined,
            location: "https://acme.zoom.us/j/123.",
          },
        ],
      },
    });
    const read = await Effect.runPromise(
      listEvents(ME, {
        from: "2026-10-01T00:00:00Z",
        to: "2026-10-08T00:00:00Z",
        limit: 50,
      }),
    );
    expect(read.map((e) => e.meetingLink)).toEqual([teams, "https://acme.zoom.us/j/123"]);
  });

  it("ends an all-day event the next day", async () => {
    replies.push({ body: event });
    await Effect.runPromise(
      createEvent(ME, { title: "Off", start: "2026-10-05", allDay: true }, false),
    );
    expect(calls[0].url.searchParams.get("sendUpdates")).toBe("none");
    expect(calls[0].body).toMatchObject({
      start: { date: "2026-10-05" },
      end: { date: "2026-10-06" },
    });
  });

  it("repeats on the day it starts in its zone", async () => {
    replies.push({ body: event });
    await Effect.runPromise(
      createEvent(
        ME,
        {
          title: "Late",
          start: "2026-11-03T04:30:00Z",
          repeat: "weekly",
          timeZone: "America/New_York",
        },
        false,
      ),
    );
    expect(calls[0].body).toMatchObject({ recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO"] });
  });

  it("keeps an event's length when it moves", async () => {
    replies.push({ body: event }, { body: event });
    await Effect.runPromise(updateEvent(ME, "ev1", { start: "2026-10-01T10:00:00Z" }, true));
    expect(calls.map((c) => c.method)).toEqual(["GET", "PATCH"]);
    expect(calls[1].body).toMatchObject({
      start: { dateTime: "2026-10-01T10:00:00.000Z" },
      end: { dateTime: "2026-10-01T10:30:00.000Z" },
    });
    expect(calls[1].body).not.toHaveProperty("summary");
  });

  it("answers an invitation as you, keeping the other attendees", async () => {
    const attendees = event.attendees.map((a) => ({ ...a, extra: { key: a.email } }));
    replies.push(
      { body: { ...event, attendees, recurrence: ["RRULE:FREQ=DAILY"] } },
      { body: event },
    );
    await Effect.runPromise(respondToEvent(ME, "ev1", "accepted"));
    expect(calls[1].method).toBe("PATCH");
    expect(calls[1].url.searchParams.get("sendUpdates")).toBe("all");
    expect(calls[1].body).toEqual({
      attendees: [
        { email: "ada@example.com", responseStatus: "accepted", extra: { key: "ada@example.com" } },
        { email: ME, self: true, responseStatus: "accepted", extra: { key: ME } },
      ],
    });
  });

  it("says when the sign-in may not use the calendar", async () => {
    replies.push({ status: 403, body: { error: { message: "Request had insufficient scopes" } } });
    await expect(
      Effect.runPromise(listEvents(ME, { from: "2026-10-01", to: "2026-10-02", limit: 5 })),
    ).rejects.toMatchObject({ _tag: "NoCalendarAccess" });
  });
});

it("keeps a lost write confirmation separate from an offline read", async () => {
  const fetch = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
  setTestHttpClient(testHttpClient(fetch));
  await expect(Effect.runPromise(listCalendars(ME))).rejects.toMatchObject({
    _tag: "ProviderOffline",
    message: "fetch failed",
  });
  await expect(
    Effect.runPromise(updateEvent(ME, "ev1", { title: "Changed" }, false)),
  ).rejects.toMatchObject({ _tag: "CalendarWriteUncertain", message: "fetch failed" });
  expect(fetch).toHaveBeenCalledTimes(2);
});
