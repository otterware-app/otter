import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { gate } from "../testing.ts";
import { closeMailbox } from "./session.ts";
class Uncertain extends Error {}
import { setPlatform, platform, type Platform } from "../platform.ts";
import {
  errorKind,
  forgetGraph,
  graph,
  graphBatch,
  GraphError,
  isUnresolvedNotificationUrl,
  tier,
} from "./graph.ts";

const ME = "me@contoso.test";
let lane: unknown;
let pending: { path: string; answer: () => void }[];

beforeEach(() => {
  pending = [];
  setPlatform({
    microsoft: { getAccessToken: async () => "token" },
    // Graph reads the lane before its first await, so a synchronous one will do.
    asyncContext: () => ({
      run: (value: unknown, fn: () => unknown) => {
        const before = lane;
        lane = value;
        try {
          return fn();
        } finally {
          lane = before;
        }
      },
      get: () => lane,
    }),
  } as unknown as Platform);
  vi.stubGlobal(
    "fetch",
    (url: string) =>
      new Promise<Response>((resolve) =>
        pending.push({ path: new URL(url).pathname, answer: () => resolve(new Response("{}")) }),
      ),
  );
});

afterEach(() => {
  forgetGraph(ME);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("Graph's requests in flight", () => {
  it("keeps a slot for the user while sync fills the rest", async () => {
    const sync = Array.from({ length: 5 }, (_, i) =>
      tier().run("sync", () => graph(ME, `/sync/${i}`)),
    );
    await settle();
    expect(pending.map((p) => p.path)).toEqual(["/v1.0/sync/0", "/v1.0/sync/1", "/v1.0/sync/2"]);

    const opened = graph(ME, "/me/calendarView");
    await settle();
    expect(pending.at(-1)?.path).toBe("/v1.0/me/calendarView");
    pending.at(-1)!.answer();
    await opened;

    while (pending.length) {
      pending.shift()!.answer();
      await settle();
    }
    await Promise.all(sync);
  });

  it("puts what the user opened first, when nothing tells sync from the user", async () => {
    const opened = { signal: new AbortController().signal, mark: () => {} };
    const sync = Array.from({ length: 6 }, (_, i) => graph(ME, `/sync/${i}`));
    await settle();
    expect(pending).toHaveLength(4);

    const message = graph(ME, "/me/messages/m1", { opened });
    await settle();
    pending.shift()!.answer();
    await settle();
    expect(pending.at(-1)?.path).toBe("/v1.0/me/messages/m1");
    pending.at(-1)!.answer();
    await message;

    while (pending.length) {
      pending.shift()!.answer();
      await settle();
    }
    await Promise.all(sync);
  });

  it("gives up on an opened message once its deadline passes", async () => {
    const deadline = new AbortController();
    const opened = { signal: deadline.signal, mark: () => {} };
    vi.stubGlobal(
      "fetch",
      (_url: string, init: RequestInit) =>
        new Promise((_, reject) =>
          init.signal!.addEventListener("abort", () => reject(init.signal!.reason)),
        ),
    );
    const message = graph(ME, "/me/messages/m1", { opened }).catch((error: unknown) => error);
    await settle();
    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    expect(errorKind(await message)).toBe("network");
  });

  it("removes an aborted opened waiter from the queue immediately without waiting for busy slots", async () => {
    const busy = Array.from({ length: 4 }, (_, i) => graph(ME, `/busy/${i}`));
    await settle();
    expect(pending).toHaveLength(4);

    const deadline = new AbortController();
    const opened = { signal: deadline.signal, mark: () => {} };
    const waiting = graph(ME, "/me/messages/m1", { opened });
    await settle();
    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    await expect(waiting).rejects.toThrow("timed out");

    while (pending.length) {
      pending.shift()!.answer();
      await settle();
    }
    await Promise.all(busy);
  });

  it("releases the Graph slot when token refresh stalls past the opened deadline", async () => {
    setPlatform({
      microsoft: {
        getAccessToken: () => new Promise<string>(() => {}),
      },
      asyncContext: () => ({
        run: (_v: unknown, fn: () => unknown) => fn(),
        get: () => undefined,
      }),
    } as unknown as Platform);

    const deadline = new AbortController();
    const stalled = graph(ME, "/me/messages/m1", {
      opened: { signal: deadline.signal, mark: () => {} },
    });
    await settle();
    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    await expect(stalled).rejects.toThrow("timed out");

    // Restore auth and confirm all 4 slots are free (none leaked by the aborted token wait).
    setPlatform({
      microsoft: { getAccessToken: async () => "token" },
      asyncContext: () => ({
        run: (_v: unknown, fn: () => unknown) => fn(),
        get: () => undefined,
      }),
    } as unknown as Platform);
    const allFour = Array.from({ length: 4 }, (_, i) => graph(ME, `/after/${i}`));
    await settle();
    expect(pending).toHaveLength(4);
    for (const p of pending) p.answer();
    await Promise.all(allFour);
  });

  it("lets the user's requests use every slot", async () => {
    void Promise.all(Array.from({ length: 4 }, (_, i) => graph(ME, `/me/events/${i}`)));
    await settle();
    expect(pending).toHaveLength(4);
    for (const p of pending) p.answer();
  });

  it("aborts a /$batch inner 429 Retry-After sleep immediately without leaving dangling timers", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            responses: [
              {
                id: "0",
                status: 429,
                headers: { "Retry-After": "60" },
                body: { error: { code: "ApplicationThrottled", message: "Too many requests" } },
              },
            ],
          }),
          { status: 200 },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const deadline = new AbortController();
    const running = Effect.runPromise(
      graphBatch(ME, [{ method: "GET", url: "/me/mailFolders/inbox?$select=id" }], {
        opened: { signal: deadline.signal, mark: () => {} },
      }),
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    await expect(running).rejects.toThrow("timed out");
    expect(vi.getTimerCount()).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not call getAccessToken and releases the slot when aborted synchronously before slot resumption", async () => {
    const getAccessToken = vi.fn(async () => "token");
    setPlatform({
      microsoft: { getAccessToken },
      asyncContext: () => ({
        run: (_v: unknown, fn: () => unknown) => fn(),
        get: () => undefined,
      }),
    } as unknown as Platform);

    const deadline = new AbortController();
    const opening = graph(ME, "/me/messages/m1", {
      opened: { signal: deadline.signal, mark: () => {} },
    });
    // Abort synchronously before await takeSlot resumes on the next microtask.
    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    await expect(opening).rejects.toThrow("timed out");
    expect(getAccessToken).not.toHaveBeenCalled();

    // Confirm no slot was leaked: all 4 concurrent requests start immediately.
    const allFour = Array.from({ length: 4 }, (_, i) => graph(ME, `/after/${i}`));
    await settle();
    expect(pending).toHaveLength(4);
    for (const p of pending) p.answer();
    await Promise.all(allFour);
  });

  it("honors explicit lane: 'prefetch' even without AsyncContext (Web Worker) so a foreground open keeps a free slot", async () => {
    setPlatform({
      microsoft: { getAccessToken: async () => "token" },
      asyncContext: () => ({
        run: (_v: unknown, fn: () => unknown) => fn(),
        get: () => undefined,
      }),
    } as unknown as Platform);

    const prefetches = Array.from({ length: 4 }, (_, i) =>
      graph(ME, `/prefetch/${i}`, { lane: "prefetch" }),
    );
    await settle();
    expect(pending.map((p) => p.path)).toEqual([
      "/v1.0/prefetch/0",
      "/v1.0/prefetch/1",
      "/v1.0/prefetch/2",
    ]);

    const opened = graph(ME, "/me/messages/clicked", {
      opened: { signal: new AbortController().signal, mark: () => {} },
    });
    await settle();
    expect(pending.at(-1)?.path).toBe("/v1.0/me/messages/clicked");
    pending.pop()!.answer();
    await opened;

    while (pending.length) {
      pending.shift()!.answer();
      await settle();
    }
    await Promise.all(prefetches);
  });
});

describe("errorKind", () => {
  it("retries a gateway's failure later, as it does a throttle", () => {
    expect(errorKind(new GraphError(504, "UnknownError", ""))).toBe("network");
    expect(errorKind(new GraphError(502, "", ""))).toBe("network");
    expect(errorKind(new GraphError(503, "", ""))).toBe("rateLimit");
  });

  it("waits for the connection when Expo's fetch drops an answer it was still reading", async () => {
    vi.stubGlobal("fetch", async () => ({
      ok: true,
      text: () => Promise.reject(new Error("Fetch request has been canceled")),
    }));
    const failed = await graph(ME, "/me/messages").catch((error: unknown) => error);
    expect(errorKind(failed)).toBe("network");
  });

  it("waits for the connection when the iPhone can't reach Microsoft to refresh the sign-in", async () => {
    setPlatform({
      ...platform(),
      microsoft: {
        // What packages/mobile/ios/MailAuth.swift throws on a URLError.
        getAccessToken: () =>
          Promise.reject(
            new Error("Couldn't reach Microsoft to refresh the sign-in: network error -1005."),
          ),
      },
    } as unknown as Platform);
    const failed = await graph(ME, "/me/messages").catch((error: unknown) => error);
    expect(errorKind(failed)).toBe("network");
  });

  it("leaves Outlook's own errors to be reported", () => {
    expect(errorKind(new GraphError(500, "ErrorInternalServerError", ""))).toBeNull();
    expect(errorKind(new GraphError(400, "ErrorInvalidRequest", ""))).toBeNull();
  });
});

it("tells Microsoft failing to resolve a notification address from other refusals", () => {
  const resolve = "Failed to resolve domain relay.otterware.app: No such host is known";
  expect(isUnresolvedNotificationUrl(new GraphError(400, "InvalidRequest", resolve))).toBe(true);
  expect(
    isUnresolvedNotificationUrl(
      new GraphError(400, "InvalidRequest", "Subscription validation request failed."),
    ),
  ).toBe(false);
  expect(isUnresolvedNotificationUrl(new GraphError(403, "Forbidden", resolve))).toBe(false);
  expect(isUnresolvedNotificationUrl(new Error(resolve))).toBe(false);
});

it.each(["gateway", "network"])(
  "doesn't replay a background send on a %s failure",
  async (failure) => {
    vi.useFakeTimers();
    const post = vi.fn(async () => {
      if (failure === "network") throw new TypeError("fetch failed");
      return new Response("", { status: 503 });
    });
    vi.stubGlobal("fetch", post);
    const result = graph(ME, "/me/messages/message/send", {
      method: "POST",
      onUncertain: (cause) => new Uncertain("Unknown outcome", { cause }),
      lane: "sync",
    }).catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    expect(await result).toBeInstanceOf(Uncertain);
    expect(post).toHaveBeenCalledOnce();
  },
);

it("checks mailbox ownership before sending with a delayed access token", async () => {
  const started = gate(),
    release = gate();
  const post = vi.fn(async () => new Response(""));
  vi.stubGlobal("fetch", post);
  setPlatform({
    ...platform(),
    microsoft: {
      getAccessToken: async () => {
        started.resolve();
        await release.promise;
        return "token";
      },
    },
  } as unknown as Platform);
  const result = graph(ME, "/me/messages/message/send", {
    method: "POST",
    onUncertain: (cause) => new Uncertain("Unknown outcome", { cause }),
  });
  await started.promise;
  await closeMailbox(ME);
  release.resolve();
  await expect(result).rejects.toThrow();
  expect(post).not.toHaveBeenCalled();
});
