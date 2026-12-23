import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/testing";
import { gate, setTestHttpClient, testHttpClient } from "@otter/runtime/testing";
import { closeMailbox, mailboxSession } from "@otter/runtime/connections/session";
import * as google from "./google.ts";
import * as outlook from "./microsoft.ts";
import type { CalendarProvider as Calendar } from "./provider.ts";
import { Superseded } from "../session.ts";

const kv = vi.hoisted(() => new Map<string, string>());
vi.mock("@otter/runtime/connections/state", () => ({
  getKv: (key: string) => Effect.sync(() => kv.get(key) ?? null),
  setKv: (key: string, value: string) => Effect.sync(() => void kv.set(key, value)),
}));

const accountId = "me@example.test";
const target = { notificationUrl: "https://relay.example.test/calendar", token: "test" };
const range = { from: "2026-10-01", to: "2026-10-08", token: null };
const token = vi.fn(() => Effect.succeed("token"));
const fetcher = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => Response.json({}));
const log = vi.fn();

function delayed(body: unknown, status = 200) {
  const started = gate(),
    release = gate();
  fetcher.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return Response.json(body, { status });
  });
  return { started: started.promise, release: release.resolve };
}

function scope() {
  let active = true;
  return {
    close: () => {
      active = false;
    },
    check: () => {
      if (!active) throw new Superseded();
    },
  };
}

beforeEach(() => {
  kv.clear();
  token.mockClear();
  fetcher.mockClear();
  log.mockClear();
  setTestHttpClient(testHttpClient(fetcher));
  setTestHost({
    google: { getAccessToken: token },
    microsoft: { getAccessToken: token },

    log,
  } as unknown as Platform);
});
afterEach(async () => {
  setTestHttpClient();
  await Effect.runPromise(closeMailbox(accountId));
});

const providers: { name: string; calendar: Calendar; key: string; next: object }[] = [
  {
    name: "Google",
    calendar: google,
    key: "googleCalendarChannels:",
    next: { nextPageToken: "next" },
  },
  {
    name: "Outlook",
    calendar: outlook,
    key: "outlookCalendarSubscription:",
    next: { "@odata.nextLink": "/next" },
  },
];
const created = (id: string) => ({ id, resourceId: "resource-" + id });

describe.each(providers)("$name calendar lifecycle", ({ calendar, key, next }) => {
  const watch = (check?: () => void) =>
    Effect.runPromise(calendar.watchEvents(accountId, ["primary"], target, check));
  const stored = () => kv.get(key + accountId);

  it("only requests a full resync for an expired token", async () => {
    fetcher.mockResolvedValueOnce(Response.json({}, { status: 410 }));
    await expect(
      Effect.runPromise(calendar.syncEvents(accountId, "primary", { ...range, token: "/expired" })),
    ).rejects.toMatchObject({ _tag: "CalendarSyncExpired" });

    fetcher.mockResolvedValueOnce(Response.json({}, { status: 410 }));
    await expect(
      Effect.runPromise(calendar.syncEvents(accountId, "primary", range)),
    ).rejects.toMatchObject({ _tag: "ProviderRefused", status: 410 });
  });

  it("keeps a broken calendar guard out of the provider failure channel", async () => {
    const exit = await Effect.runPromiseExit(
      calendar.listCalendars(accountId, () => {
        throw new Error("broken guard");
      }),
    );
    expect(exit._tag === "Failure" && Cause.hasDies(exit.cause)).toBe(true);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("reuses a healthy watch and forgets it on shutdown", async () => {
    fetcher.mockResolvedValueOnce(Response.json(created("live")));
    expect(await watch()).toBe(true);
    expect(await watch()).toBe(true);
    expect(fetcher).toHaveBeenCalledOnce();
    await Effect.runPromise(calendar.stopWatchingEvents(accountId));
    expect(stored()).toBe("");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("loads every calendar list page while the account remains active", async () => {
    const page = (id: string) => ({ items: [{ id }], value: [{ id }] });
    fetcher
      .mockResolvedValueOnce(Response.json({ ...page("first"), ...next }))
      .mockResolvedValueOnce(Response.json(page("second")));
    const calendars = await Effect.runPromise(calendar.listCalendars(accountId));
    expect(calendars.map((c) => c.id)).toEqual(["first", "second"]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("never persists an old watch or cleans it up through a replacement mailbox", async () => {
    const request = delayed(created("old"));
    const result = watch();
    await request.started;
    await Effect.runPromise(closeMailbox(accountId));
    mailboxSession(accountId);
    kv.set(key + accountId, "replacement");
    request.release();
    await expect(result).rejects.toThrow();
    expect(stored()).toBe("replacement");
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("only releases its own new watch after the calendar was disabled and enabled", async () => {
    const owner = scope();
    const request = delayed(created("old"));
    const old = watch(owner.check);
    await request.started;
    owner.close();
    await Effect.runPromise(calendar.stopWatchingEvents(accountId));
    fetcher.mockResolvedValueOnce(Response.json(created("new")));
    expect(await watch()).toBe(true);
    const saved = stored();
    expect(saved).toContain('"new"');
    request.release();
    await expect(old).rejects.toThrow();
    expect(stored()).toBe(saved);
    const [url, init] = fetcher.mock.calls.at(-1)!;
    expect(url + String(init?.body)).toContain("old");
    expect(url + String(init?.body)).not.toContain("new");
  });

  it("doesn't turn a late refusal into polling or overwrite a newer calendar's watch", async () => {
    const owner = scope();
    const request = delayed({}, 403);
    const result = watch(owner.check);
    await request.started;
    owner.close();
    kv.set(key + accountId, "replacement");
    request.release();
    await expect(result).rejects.toMatchObject({ _tag: "Superseded" });
    expect(stored()).toBe("replacement");
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("doesn't create a watch when the calendar was disabled during authorization", async () => {
    const owner = scope(),
      started = gate(),
      release = gate();
    token.mockImplementationOnce(() =>
      Effect.promise(async () => {
        started.resolve();
        await release.promise;
        return "token";
      }),
    );
    const result = watch(owner.check);
    await started.promise;
    owner.close();
    release.resolve();
    await expect(result).rejects.toMatchObject({ _tag: "Superseded" });
    expect(fetcher).not.toHaveBeenCalled();
    expect(stored()).toBeUndefined();
  });

  it("doesn't refresh tokens or touch a new watch during late cleanup", async () => {
    fetcher.mockResolvedValueOnce(Response.json(created("old")));
    await watch();
    const request = delayed({}, 401);
    const stop = Effect.runPromise(calendar.stopWatchingEvents(accountId));
    await request.started;
    await Effect.runPromise(closeMailbox(accountId));
    mailboxSession(accountId);
    kv.set(key + accountId, "replacement");
    request.release();
    await stop;
    expect(stored()).toBe("replacement");
    expect(token).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("doesn't resume cleanup through a re-enabled calendar when a token expires", async () => {
    fetcher.mockResolvedValueOnce(Response.json(created("old")));
    await watch();
    const owner = scope();
    const request = delayed({}, 401);
    const stop = Effect.runPromise(calendar.stopWatchingEvents(accountId, owner.check));
    await request.started;
    owner.close();
    kv.set(key + accountId, "replacement");
    request.release();
    await stop;
    expect(stored()).toBe("replacement");
    expect(token).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("rejects a stale teardown before it can erase the newest watch", async () => {
    const owner = scope();
    owner.close();
    kv.set(key + accountId, "replacement");
    await expect(
      Effect.runPromise(calendar.stopWatchingEvents(accountId, owner.check)),
    ).rejects.toMatchObject({ _tag: "Superseded" });
    expect(stored()).toBe("replacement");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each(["events", "calendars"] as const)(
    "doesn't request the next page of %s after a toggle",
    async (kind) => {
      const owner = scope();
      const request = delayed(next);
      const result =
        kind === "events"
          ? Effect.runPromise(calendar.syncEvents(accountId, "primary", range, owner.check))
          : Effect.runPromise(calendar.listCalendars(accountId, owner.check));
      await request.started;
      owner.close();
      request.release();
      await expect(result).rejects.toMatchObject({ _tag: "Superseded" });
      expect(fetcher).toHaveBeenCalledOnce();
    },
  );

  it("doesn't follow an old sync cursor after reconnect", async () => {
    const request = delayed(next);
    const result = Effect.runPromise(calendar.syncEvents(accountId, "primary", range));
    await request.started;
    await Effect.runPromise(closeMailbox(accountId));
    mailboxSession(accountId);
    request.release();
    await expect(result).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledOnce();
  });
});

it("retires only the uncommitted Google channels after a multi-calendar request is superseded", async () => {
  const owner = scope();
  const key = "googleCalendarChannels:" + accountId;
  kv.set(key, JSON.stringify({ old: created("previous") }));
  fetcher.mockResolvedValueOnce(Response.json(created("first")));
  const request = delayed(created("second"));
  const result = Effect.runPromise(
    google.watchEvents(accountId, ["a", "b", "c"], target, owner.check),
  );
  await request.started;
  owner.close();
  kv.set(key, "replacement");
  request.release();
  await expect(result).rejects.toMatchObject({ _tag: "Superseded" });
  const stopped = fetcher.mock.calls.filter(([url]) => String(url).endsWith("/channels/stop"));
  expect(stopped.map(([, init]) => JSON.parse(String(init?.body)).id).sort()).toEqual([
    "first",
    "second",
  ]);
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(kv.get(key)).toBe("replacement");
});

it("doesn't replace a refused Outlook renewal once the watch is superseded", async () => {
  const owner = scope();
  const key = "outlookCalendarSubscription:" + accountId;
  kv.set(
    key,
    JSON.stringify({ id: "old", notificationUrl: target.notificationUrl, expiration: 0 }),
  );
  const request = delayed({}, 404);
  const result = Effect.runPromise(outlook.watchEvents(accountId, ["a"], target, owner.check));
  await request.started;
  owner.close();
  kv.set(key, "replacement");
  request.release();
  await expect(result).rejects.toMatchObject({ _tag: "Superseded" });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0][1]?.method).toBe("PATCH");
  expect(kv.get(key)).toBe("replacement");
});

describe("an Outlook calendar subscription Graph can't validate", () => {
  const key = "outlookCalendarSubscription:" + accountId;
  const refused = (message: string) =>
    fetcher.mockResolvedValueOnce(
      Response.json({ error: { code: "InvalidRequest", message } }, { status: 400 }),
    );
  const levels = () => log.mock.calls.map(([level]) => level);

  it("polls when Microsoft can't resolve the relay, and subscribes on the next sync", async () => {
    refused("Failed to resolve domain relay.otterware.app: No such host is known");
    expect(await Effect.runPromise(outlook.watchEvents(accountId, ["a"], target))).toBe(false);
    expect(kv.get(key)).toBeUndefined();
    expect(levels()).toEqual(["warn"]);

    fetcher.mockResolvedValueOnce(Response.json(created("live")));
    expect(await Effect.runPromise(outlook.watchEvents(accountId, ["a"], target))).toBe(true);
    expect(kv.get(key)).toContain('"live"');
    expect(fetcher.mock.calls.map(([, init]) => init?.method)).toEqual(["POST", "POST"]);
  });

  it("still reports any other refusal", async () => {
    refused(
      "Subscription validation request failed. Response must exactly match validationToken query parameter.",
    );
    expect(await Effect.runPromise(outlook.watchEvents(accountId, ["a"], target))).toBe(false);
    expect(levels()).toEqual(["error"]);
  });
});

it("doesn't submit an Outlook RSVP again after an uncertain response", async () => {
  fetcher
    .mockResolvedValueOnce(Response.json({ id: "invite" }))
    .mockResolvedValueOnce(
      Response.json({ error: { message: "Lost confirmation" } }, { status: 503 }),
    );
  await expect(
    Effect.runPromise(outlook.respondToEvent(accountId, "invite", "accepted")),
  ).rejects.toMatchObject({
    _tag: "CalendarWriteUncertain",
    message: expect.stringContaining("Lost confirmation"),
  });
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
});

it("retries a throttled Outlook RSVP before reading the updated event", async () => {
  fetcher
    .mockResolvedValueOnce(Response.json({ id: "invite" }))
    .mockResolvedValueOnce(Response.json({}, { status: 429 }))
    .mockResolvedValueOnce(new Response(null, { status: 202 }))
    .mockResolvedValueOnce(
      Response.json({ id: "invite", responseStatus: { response: "accepted" } }),
    );
  const event = await Effect.runPromise(outlook.respondToEvent(accountId, "invite", "accepted"));
  expect(event.response).toBe("accepted");
  expect(fetcher.mock.calls.map(([, init]) => init?.method)).toEqual([
    "GET",
    "POST",
    "POST",
    "GET",
  ]);
});

it("keeps a healthy Google channel when another stored channel is unreadable", async () => {
  const key = "googleCalendarChannels:" + accountId;
  const live = {
    ...created("live"),
    address: target.notificationUrl,
    expiration: Date.now() + 172_800_000,
    metadata: "keep",
  };
  kv.set(key, JSON.stringify({ primary: live, other: null }));
  expect(await Effect.runPromise(google.watchEvents(accountId, ["primary"], target))).toBe(true);
  expect(fetcher).not.toHaveBeenCalled();
  expect(JSON.parse(kv.get(key)!)).toEqual({ primary: live });
});
