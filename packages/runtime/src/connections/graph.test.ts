import { SendUncertain } from "@otter/contracts/failures";
import * as S from "effect/Schema";
import { unlessAborted } from "../pool.ts";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { testClock, gate, setTestHttpClient, testHttpClient } from "../testing.ts";
import { closeMailbox } from "./session.ts";

import { type Platform } from "../platform.ts";
import { setTestHost, testHost } from "../test-host.ts";
import {
  forgetGraph,
  askGraph,
  graphBatch,
  graphFailure,
  isUnresolvedNotificationUrl,
  type GraphInit,
} from "./graph.ts";

import { CurrentLane } from "./requests.ts";
const graph = (id: string, path: string, init?: GraphInit, deadline?: AbortSignal) =>
  time.run(unlessAborted(askGraph(S.Unknown, id, path, init), deadline));
const ME = "me@contoso.test";

let pending: { path: string; answer: () => void }[];

let time: Awaited<ReturnType<typeof testClock>>;
beforeEach(async () => {
  time = await testClock();
  pending = [];
  setTestHost({
    microsoft: { getAccessToken: () => Effect.succeed("token") },
  } as unknown as Platform);
  setTestHttpClient(
    testHttpClient(
      (url) =>
        new Promise<Response>((resolve) =>
          pending.push({
            path: new URL(String(url)).pathname,
            answer: () => resolve(new Response("{}")),
          }),
        ),
    ),
  );
});

afterEach(async () => {
  forgetGraph(ME);
  await time.close();
  setTestHttpClient();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("Graph's requests in flight", () => {
  it("keeps a slot for the user while sync fills the rest", async () => {
    const sync = Array.from({ length: 5 }, (_, i) =>
      time.run(
        askGraph(S.Unknown, ME, `/sync/${i}`).pipe(Effect.provideService(CurrentLane, "sync")),
      ),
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
    const opened = { mark: () => {} };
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
    const opened = { mark: () => {} };
    setTestHttpClient(
      testHttpClient(
        (_url, init = {}) =>
          new Promise((_, reject) =>
            init.signal!.addEventListener("abort", () => reject(init.signal!.reason)),
          ),
      ),
    );
    const message = graph(ME, "/me/messages/m1", { opened }, deadline.signal).catch(
      (error: unknown) => error,
    );
    await settle();
    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    expect(await message).toMatchObject({ name: "TimeoutError" });
  });

  it("removes an aborted opened waiter from the queue immediately without waiting for busy slots", async () => {
    const busy = Array.from({ length: 4 }, (_, i) => graph(ME, `/busy/${i}`));
    await settle();
    expect(pending).toHaveLength(4);

    const deadline = new AbortController();
    const opened = { mark: () => {} };
    const waiting = graph(ME, "/me/messages/m1", { opened }, deadline.signal);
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
    setTestHost({
      microsoft: {
        getAccessToken: () => Effect.never,
      },
    } as unknown as Platform);

    const deadline = new AbortController();
    const stalled = graph(ME, "/me/messages/m1", { opened: { mark: () => {} } }, deadline.signal);
    await settle();
    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    await expect(stalled).rejects.toThrow("timed out");

    // Restore auth and confirm all 4 slots are free (none leaked by the aborted token wait).
    setTestHost({
      microsoft: { getAccessToken: () => Effect.succeed("token") },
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
    setTestHttpClient(testHttpClient(fetchMock));

    const deadline = new AbortController();
    const running = time.run(
      unlessAborted(
        graphBatch(ME, [{ method: "GET", url: "/me/mailFolders/inbox?$select=id" }], {
          opened: { mark: () => {} },
        }),
        deadline.signal,
      ),
    );

    await time.adjust(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(time.pending()).toBe(1);

    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    await expect(running).rejects.toThrow("timed out");
    expect(time.pending()).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not call getAccessToken and releases the slot when aborted synchronously before slot resumption", async () => {
    const getAccessToken = vi.fn(() => Effect.succeed("token"));
    setTestHost({
      microsoft: { getAccessToken },
    } as unknown as Platform);

    const deadline = new AbortController();
    const opening = graph(ME, "/me/messages/m1", { opened: { mark: () => {} } }, deadline.signal);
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
    setTestHost({
      microsoft: { getAccessToken: () => Effect.succeed("token") },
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
      opened: { mark: () => {} },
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

describe("Graph failures", () => {
  it("retries a gateway's failure later, as it does a throttle", () => {
    expect(graphFailure(504, "UnknownError", "")).toMatchObject({ _tag: "ProviderTimedOut" });
    expect(graphFailure(502, "", "")).toMatchObject({ _tag: "ProviderOffline" });
    expect(graphFailure(503, "", "")).toMatchObject({ _tag: "ProviderRateLimited" });
  });

  it("waits for the connection when Expo's fetch drops an answer it was still reading", async () => {
    setTestHttpClient(
      testHttpClient(
        async () =>
          new Response(
            new ReadableStream({
              start(controller) {
                controller.error(new Error("Fetch request has been canceled"));
              },
            }),
          ),
      ),
    );
    const failed = await graph(ME, "/me/messages").catch((error: unknown) => error);
    expect(failed).toMatchObject({ _tag: "ProviderOffline" });
  });

  it("waits for the connection when the iPhone can't reach Microsoft to refresh the sign-in", async () => {
    setTestHost({
      ...testHost(),
      microsoft: {
        // What packages/mobile/ios/MailAuth.swift throws on a URLError.
        getAccessToken: () =>
          Effect.fail(
            new Error("Couldn't reach Microsoft to refresh the sign-in: network error -1005."),
          ),
      },
    } as unknown as Platform);
    const failed = await graph(ME, "/me/messages").catch((error: unknown) => error);
    expect(failed).toMatchObject({ _tag: "ProviderOffline" });
  });

  it("leaves Outlook's own errors to be reported", () => {
    expect(graphFailure(500, "ErrorInternalServerError", "")).toMatchObject({
      _tag: "ProviderRefused",
    });
    expect(graphFailure(400, "ErrorInvalidRequest", "")).toMatchObject({ _tag: "ProviderRefused" });
  });
});

it("tells Microsoft failing to resolve a notification address from other refusals", () => {
  const resolve = "Failed to resolve domain relay.otterware.app: No such host is known";
  expect(isUnresolvedNotificationUrl(graphFailure(400, "InvalidRequest", resolve))).toBe(true);
  expect(
    isUnresolvedNotificationUrl(
      graphFailure(400, "InvalidRequest", "Subscription validation request failed."),
    ),
  ).toBe(false);
  expect(isUnresolvedNotificationUrl(graphFailure(403, "Forbidden", resolve))).toBe(false);
  expect(isUnresolvedNotificationUrl(new Error(resolve))).toBe(false);
});

it.each(["gateway", "network", "stalled body"])(
  "doesn't replay a background send on a %s failure",
  async (failure) => {
    const post = vi.fn(async () => {
      if (failure === "network") throw new TypeError("fetch failed");
      if (failure === "stalled body") return new Response(new ReadableStream());
      return new Response("", { status: 503 });
    });
    setTestHttpClient(testHttpClient(post));
    const result = graph(ME, "/me/messages/message/send", {
      method: "POST",
      onUncertain: (cause) => new SendUncertain({ cause }),
      lane: "sync",
    }).catch((error: unknown) => error);
    await time.adjust(90_000);
    expect(await result).toBeInstanceOf(SendUncertain);
    expect(post).toHaveBeenCalledOnce();
  },
);

it("checks mailbox ownership before sending with a delayed access token", async () => {
  const started = gate(),
    release = gate();
  const post = vi.fn(async () => new Response(""));
  setTestHttpClient(testHttpClient(post));
  setTestHost({
    ...testHost(),
    microsoft: {
      getAccessToken: () =>
        Effect.promise(async () => {
          started.resolve();
          await release.promise;
          return "token";
        }),
    },
  } as unknown as Platform);
  const result = graph(ME, "/me/messages/message/send", {
    method: "POST",
    onUncertain: (cause) => new SendUncertain({ cause }),
  });
  await started.promise;
  await time.run(closeMailbox(ME));
  release.resolve();
  await expect(result).rejects.toThrow();
  expect(post).not.toHaveBeenCalled();
});
