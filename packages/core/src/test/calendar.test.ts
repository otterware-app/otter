import { DatabaseSync } from "node:sqlite";
import type { CalendarEvent } from "@otter/contracts/calendar";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import {
  CalendarSyncExpired,
  NoCalendarAccess,
  type CalendarProvider as Provider,
} from "@otter/extension-calendar/core/providers/provider";
import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/test-host";
import { gate, type Promised } from "@otter/runtime/testing";
import * as store from "@otter/extension-calendar/core/calendar-store";
import { forgetCalendarAccount } from "@otter/extension-calendar/core/calendar-sync";
import { invitations } from "@otter/extension-calendar/core/invitations";
import { calendar } from "@otter/extension-calendar/core/operations";
import {
  calendarSession,
  openCalendarSync,
  Superseded,
} from "@otter/extension-calendar/core/session";
import { syncCalendar } from "@otter/extension-calendar/core/windows";

const provider = vi.hoisted(() => ({
  syncEvents: vi.fn<Promised<Provider["syncEvents"]>>(),
  createEvent: vi.fn<Promised<Provider["createEvent"]>>(),
  updateEvent: vi.fn<Promised<Provider["updateEvent"]>>(),
  respond: vi.fn<Promised<Provider["respond"]>>(),
  stopWatchingEvents: vi.fn<Promised<Provider["stopWatchingEvents"]>>(),
}));

vi.mock("@otter/extension-calendar/core/providers/index", async () => {
  const { answering } = await import("@otter/runtime/testing");
  const calendarProvider = () => ({
    syncEvents: answering(provider.syncEvents),
    createEvent: answering(provider.createEvent),
    updateEvent: answering(provider.updateEvent),
    respond: answering(provider.respond),
    stopWatchingEvents: answering(provider.stopWatchingEvents),
  });
  return { calendarProvider, providerForAccount: calendarProvider };
});

const accountId = "work@example.test";
const calendarId = "primary";
const original: CalendarEvent = {
  id: "shared",
  title: "First",
  start: "2026-03-02T09:00:00Z",
  end: "2026-03-02T10:00:00Z",
  allDay: false,
  location: null,
  description: null,
  status: "confirmed",
  organizer: null,
  attendees: [],
  response: null,
  meetingLink: null,
  htmlLink: null,
  recurring: false,
  seriesId: null,
  reminders: null,
};
const broadcast = vi.fn();
const read = () => Effect.runSync(store.getEvent(accountId, calendarId, original.id));
const list = (ids: string[] = [calendarId]) =>
  Effect.runPromise(
    calendar.listEvents({
      calendars: ids.map((id) => ({ accountId, calendarId: id })),
      from: original.start,
      to: original.end,
    }),
  );
const edit = (title: string) =>
  Effect.runPromise(
    calendar.updateEvent({
      accountId,
      calendarId,
      eventId: original.id,
      patch: { title },
    }),
  );
let db: DatabaseSync;

beforeEach(() => {
  vi.resetAllMocks();
  db = new DatabaseSync(":memory:");
  setTestHost({ database: () => db, broadcast, log: vi.fn() } as unknown as Platform);
  const stop = openCalendarSync();
  provider.stopWatchingEvents.mockResolvedValue(undefined);
  return async () => {
    await Effect.runPromise(stop);
    db.close();
  };
});

it("limits range fetches, preserves order and isolates one calendar's refusal", async () => {
  const started = gate();
  const release = gate();
  let active = 0;
  let peak = 0;
  provider.syncEvents.mockImplementation(async (_, id) => {
    peak = Math.max(peak, ++active);
    if (active === 4) started.resolve();
    await release.promise;
    active--;
    if (id === "b") throw new NoCalendarAccess({ message: "No access" });
    return { token: id, events: [{ ...original, title: id }], removed: [] };
  });
  const ids = ["a", "b", "c", "d", "e", "f"];
  const ranges = list(ids);
  await started.promise;
  release.resolve();
  const result = await ranges;
  expect(peak).toBe(4);
  expect(result.map((r) => r.calendarId)).toEqual(ids);
  expect(result[1]).toMatchObject({ error: "noAccess", message: "No access" });
  expect(result[5]).toMatchObject({ events: [{ title: "f" }] });
  await list(["a", "f"]);
  expect(provider.syncEvents).toHaveBeenCalledTimes(6);
});

it("doesn't start a queued fifth calendar on the replacement mailbox", async () => {
  const started = gate();
  const release = gate();
  provider.syncEvents.mockImplementation(async () => {
    if (provider.syncEvents.mock.calls.length === 4) started.resolve();
    await release.promise;
    return { token: "old", events: [original], removed: [] };
  });
  const ranges = list(["a", "b", "c", "d", "e"]);
  await started.promise;
  Effect.runSync(forgetCalendarAccount(accountId));
  calendarSession(accountId);
  release.resolve();
  await expect(ranges).rejects.toThrow(Superseded);
  expect(provider.syncEvents).toHaveBeenCalledTimes(4);
  expect(Effect.runSync(store.windowOf(accountId, "a"))).toBeNull();
  expect(broadcast).not.toHaveBeenCalled();
});

it("queues edits to the same event and rolls a rejection back to the last commit", async () => {
  const release = gate();
  Effect.runSync(store.putEvent(accountId, calendarId, original));
  provider.updateEvent
    .mockImplementationOnce(async () => {
      await release.promise;
      return { ...original, title: "First accepted" };
    })
    .mockRejectedValueOnce(new Error("Second refused"));
  const first = edit("First preview");
  const second = edit("Second preview");
  expect(read()?.title).toBe("First preview");
  expect(provider.updateEvent).toHaveBeenCalledOnce();
  release.resolve();
  await first;
  await expect(second).rejects.toThrow("Second refused");
  expect(read()?.title).toBe("First accepted");
});

it("lets a reconnected mailbox edit immediately, ignoring the old commit and waiting edit", async () => {
  const release = gate();
  Effect.runSync(store.putEvent(accountId, calendarId, original));
  provider.updateEvent
    .mockImplementationOnce(async () => {
      await release.promise;
      return { ...original, title: "Old response" };
    })
    .mockResolvedValueOnce({ ...original, title: "New response" });
  const old = edit("Pending");
  const waiting = edit("Queued");
  Effect.runSync(forgetCalendarAccount(accountId));
  Effect.runSync(store.putEvent(accountId, calendarId, original));
  await edit("Replacement");
  release.resolve();
  await old;
  await expect(waiting).rejects.toThrow(Superseded);
  expect(read()?.title).toBe("New response");
  expect(provider.updateEvent).toHaveBeenCalledTimes(2);
});

it("drops a stale delta and its token if a user edit finished during the request", async () => {
  const started = gate();
  const release = gate();
  const session = calendarSession(accountId);
  provider.syncEvents
    .mockResolvedValueOnce({ token: "v1", events: [original], removed: [] })
    .mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      return { token: "v2", events: [], removed: [original.id] };
    });
  await Effect.runPromise(syncCalendar(session, calendarId));
  const delta = Effect.runPromise(syncCalendar(session, calendarId));
  await started.promise;
  provider.updateEvent.mockResolvedValueOnce({ ...original, title: "Edited" });
  await edit("Edited");
  release.resolve();
  await expect(delta).rejects.toThrow(Superseded);
  expect(read()?.title).toBe("Edited");
  expect(Effect.runSync(store.windowOf(accountId, calendarId))?.token).toBe("v1");
});

it("re-lists an expired delta window exactly once", async () => {
  const session = calendarSession(accountId);
  provider.syncEvents
    .mockResolvedValueOnce({ token: "v1", events: [], removed: [] })
    .mockRejectedValueOnce(new CalendarSyncExpired())
    .mockResolvedValueOnce({ token: "v2", events: [original], removed: [] });
  await Effect.runPromise(syncCalendar(session, calendarId));
  await Effect.runPromise(syncCalendar(session, calendarId));
  expect(provider.syncEvents.mock.calls.map(([, , request]) => request.token)).toEqual([
    null,
    "v1",
    null,
  ]);
  expect(Effect.runSync(store.windowOf(accountId, calendarId))?.token).toBe("v2");
});

it.each(["work@example.test", "other@example.test"])(
  "clears ownership of an invitation when %s is removed",
  async (removed) => {
    const target = { accountId: "other@example.test" };
    const invite = invitations(accountId, target);
    const release = gate();
    provider.createEvent.mockImplementationOnce(async () => {
      await release.promise;
      return original;
    });
    const adding = Effect.runPromise(
      invite.add("uid", {
        title: original.title,
        start: original.start,
        end: original.end,
      }),
    );
    Effect.runSync(forgetCalendarAccount(removed));
    release.resolve();
    await expect(adding).rejects.toThrow(Superseded);
    expect(Effect.runSync(invitations(accountId).added("uid"))).toBeNull();
    await expect(Effect.runPromise(invite.respond("uid", "accepted"))).rejects.toThrow(Superseded);
    expect(provider.respond).not.toHaveBeenCalled();
  },
);

it("reopens the calendar schema and statements when a database bridge is reused by another host", () => {
  const first = db;
  const bridge = {
    exec: (sql: string) => db.exec(sql),
    prepare: (sql: string) => db.prepare(sql),
  };
  const host = () => setTestHost({ database: () => bridge } as unknown as Platform);
  const events = () =>
    Effect.runSync(store.eventsIn(accountId, calendarId, 0, Date.parse("2030-01-01")));
  host();
  Effect.runSync(store.putEvent(accountId, calendarId, original));
  expect(events()).toEqual([original]);
  db = new DatabaseSync(":memory:");
  try {
    host();
    expect(events()).toEqual([]);
    Effect.runSync(store.putEvent(accountId, calendarId, { ...original, title: "Next" }));
    expect(read()?.title).toBe("Next");
  } finally {
    first.close();
  }
});

it("commits an accepted edit once when the caller stops waiting", async () => {
  const started = gate(),
    release = gate();
  Effect.runSync(store.putEvent(accountId, calendarId, original));
  provider.updateEvent.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return { ...original, title: "Confirmed" };
  });
  const editing = Effect.runFork(
    calendar.updateEvent({
      accountId,
      calendarId,
      eventId: original.id,
      patch: { title: "Preview" },
    }),
  );
  await started.promise;
  editing.interruptUnsafe();
  release.resolve();
  await Effect.runPromise(Fiber.await(editing));
  expect(provider.updateEvent).toHaveBeenCalledOnce();
  expect(read()?.title).toBe("Confirmed");
});

it("keeps unfamiliar calendar and event fields and skips unreadable neighbors", () => {
  const event = {
    ...original,
    seriesId: "series",
    extra: { key: 1 },
    attendees: [{ email: accountId, response: "accepted" as const, extra: 2 }],
  };
  Effect.runSync(store.putEvent(accountId, calendarId, event));
  Effect.runSync(store.putEvent(accountId, calendarId, { ...event, id: "broken" }));
  db.prepare("UPDATE calendar_events SET event = ? WHERE id = ?").run("{", "broken");
  expect(
    Effect.runSync(store.eventsIn(accountId, calendarId, 0, Date.parse("2030-01-01"))),
  ).toEqual([event]);
  Effect.runSync(store.answerSeries(accountId, calendarId, "series", "declined"));
  expect(
    Effect.runSync(store.eventsIn(accountId, calendarId, 0, Date.parse("2030-01-01"))),
  ).toEqual([{ ...event, response: "declined" }]);
  const item = { id: calendarId, name: "Work", meetings: "other", extra: 3 };
  db.prepare("INSERT INTO calendar_lists (accountId,list) VALUES (?,?)").run(
    accountId,
    JSON.stringify({ syncedAt: 1, calendars: [null, item], extra: 4 }),
  );
  expect(Effect.runSync(store.getList(accountId))).toEqual({
    syncedAt: 1,
    calendars: [item],
    extra: 4,
  });
});

it("keeps an unchanged list identical for the sync change check", () => {
  const saved = { calendars: [], syncedAt: 123 };
  Effect.runSync(store.saveList(accountId, saved));
  expect(JSON.stringify(Effect.runSync(store.getList(accountId)))).toEqual(JSON.stringify(saved));
});
