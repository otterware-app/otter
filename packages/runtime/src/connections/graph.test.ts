import { layer } from "@effect/vitest";
import { describe, expect, it } from "vite-plus/test";
import { SendUncertain } from "@otter/contracts/failures";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as S from "effect/Schema";
import { TestClock } from "effect/testing";
import { unlessAborted } from "../pool.ts";
import { Graph, graphLayer, ME } from "./graph-fixture.ts";
import {
  askGraph,
  graphBatch,
  graphFailure,
  isUnresolvedNotificationUrl,
  type GraphInit,
} from "./graph.ts";
import { CurrentLane } from "./requests.ts";
import { closeMailbox } from "./session.ts";

const opened = { mark: () => {} };
const openMessage = (signal: AbortSignal) =>
  Effect.forkChild(unlessAborted(askGraph(S.Unknown, ME, "/me/messages/m1", { opened }), signal), {
    startImmediately: true,
  });

const timeOut = Effect.fnUntraced(function* (
  deadline: AbortController,
  fiber: Fiber.Fiber<unknown, Error>,
) {
  deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
  const failure = yield* Effect.flip(Fiber.join(fiber));
  expect(failure).toMatchObject({ name: "TimeoutError", message: "The request timed out." });
});

const inFlight = Effect.fnUntraced(function* (path: string, count: number, init?: GraphInit) {
  const { fetch } = yield* Graph;
  const pending: { path: string; answer: () => void }[] = [];
  fetch.mockImplementation(
    (url) =>
      new Promise<Response>((resolve) =>
        pending.push({
          path: new URL(String(url)).pathname,
          answer: () => resolve(new Response("{}")),
        }),
      ),
  );
  const fibers = yield* Effect.forEach(Array.from({ length: count }), (_, i) =>
    Effect.forkChild(askGraph(S.Unknown, ME, `${path}/${i}`, init)),
  );
  yield* TestClock.adjust(0);
  const finish = Effect.gen(function* () {
    while (pending.length) {
      pending.shift()!.answer();
      yield* TestClock.adjust(0);
    }
    yield* Fiber.joinAll(fibers);
  });
  return { pending, finish };
});

const checkAllSlots = Effect.fnUntraced(function* (path = "/after") {
  const { pending, finish } = yield* inFlight(path, 4);
  expect(pending).toHaveLength(4);
  yield* finish;
});

layer(graphLayer, { buildPerTest: true })((it) => {
  describe("Graph's requests in flight", () => {
    it.effect("keeps a slot for the user while sync fills the rest", () =>
      Effect.gen(function* () {
        const { pending, finish } = yield* inFlight("/sync", 5).pipe(
          Effect.provideService(CurrentLane, "sync"),
        );
        expect(pending.map((p) => p.path)).toEqual([
          "/v1.0/sync/0",
          "/v1.0/sync/1",
          "/v1.0/sync/2",
        ]);
        const calendar = yield* Effect.forkChild(askGraph(S.Unknown, ME, "/me/calendarView"));
        yield* TestClock.adjust(0);
        expect(pending.at(-1)?.path).toBe("/v1.0/me/calendarView");
        pending.pop()!.answer();
        yield* Fiber.join(calendar);
        yield* finish;
      }),
    );

    it.effect("puts what the user opened first, when nothing tells sync from the user", () =>
      Effect.gen(function* () {
        const { pending, finish } = yield* inFlight("/sync", 6);
        expect(pending).toHaveLength(4);
        const message = yield* Effect.forkChild(
          askGraph(S.Unknown, ME, "/me/messages/m1", { opened }),
        );
        yield* TestClock.adjust(0);
        pending.shift()!.answer();
        yield* TestClock.adjust(0);
        expect(pending.at(-1)?.path).toBe("/v1.0/me/messages/m1");
        pending.pop()!.answer();
        yield* Fiber.join(message);
        yield* finish;
      }),
    );

    it.effect("gives up on an opened message once its deadline passes", () =>
      Effect.gen(function* () {
        const { fetch } = yield* Graph;
        const deadline = new AbortController();
        fetch.mockImplementation(
          (_url, init = {}) =>
            new Promise((_, reject) =>
              init.signal!.addEventListener("abort", () => reject(init.signal!.reason)),
            ),
        );
        const message = yield* openMessage(deadline.signal);
        yield* TestClock.adjust(0);
        expect(fetch).toHaveBeenCalledOnce();
        yield* timeOut(deadline, message);
      }),
    );

    it.effect("removes an aborted opened waiter without waiting for busy slots", () =>
      Effect.gen(function* () {
        const { pending, finish } = yield* inFlight("/busy", 4);
        expect(pending).toHaveLength(4);
        const deadline = new AbortController();
        const waiting = yield* openMessage(deadline.signal);
        yield* TestClock.adjust(0);
        yield* timeOut(deadline, waiting);
        yield* finish;
      }),
    );

    it.effect("releases the Graph slot when token refresh stalls past the opened deadline", () =>
      Effect.gen(function* () {
        const { getAccessToken } = yield* Graph;
        getAccessToken.mockReturnValueOnce(Effect.never);
        const deadline = new AbortController();
        const stalled = yield* openMessage(deadline.signal);
        yield* TestClock.adjust(0);
        expect(getAccessToken).toHaveBeenCalledOnce();
        yield* timeOut(deadline, stalled);
        yield* checkAllSlots();
      }),
    );

    it.effect("lets the user's requests use every slot", () => checkAllSlots("/me/events"));

    it.effect("aborts a /$batch inner 429 Retry-After sleep without leaving dangling timers", () =>
      Effect.gen(function* () {
        const { fetch } = yield* Graph;
        fetch.mockImplementation(async () =>
          Response.json({
            responses: [
              {
                id: "0",
                status: 429,
                headers: { "Retry-After": "60" },
                body: { error: { code: "ApplicationThrottled", message: "Too many requests" } },
              },
            ],
          }),
        );
        const clock = yield* TestClock.testClockWith(Effect.succeed);
        const deadline = new AbortController();
        const batch = graphBatch(ME, [{ method: "GET", url: "/me/mailFolders/inbox?$select=id" }], {
          opened,
        });
        const running = yield* Effect.forkChild(unlessAborted(batch, deadline.signal));
        yield* TestClock.adjust(0);
        expect(fetch).toHaveBeenCalledOnce();
        expect(clock.stateUnsafe().sleeps).toHaveLength(1);
        yield* timeOut(deadline, running);
        expect(clock.stateUnsafe().sleeps).toHaveLength(0);
        expect(fetch).toHaveBeenCalledOnce();
      }),
    );

    it.effect("skips authorization and releases the slot when aborted before slot resumption", () =>
      Effect.gen(function* () {
        const { getAccessToken } = yield* Graph;
        const deadline = new AbortController();
        const opening = yield* openMessage(deadline.signal);
        yield* timeOut(deadline, opening);
        expect(getAccessToken).not.toHaveBeenCalled();
        yield* checkAllSlots();
      }),
    );

    it.effect("keeps a slot for the user with an explicit prefetch lane and no AsyncContext", () =>
      Effect.gen(function* () {
        const { pending, finish } = yield* inFlight("/prefetch", 4, { lane: "prefetch" });
        expect(pending.map((p) => p.path)).toEqual([
          "/v1.0/prefetch/0",
          "/v1.0/prefetch/1",
          "/v1.0/prefetch/2",
        ]);
        const message = yield* Effect.forkChild(
          askGraph(S.Unknown, ME, "/me/messages/clicked", { opened }),
        );
        yield* TestClock.adjust(0);
        expect(pending.at(-1)?.path).toBe("/v1.0/me/messages/clicked");
        pending.pop()!.answer();
        yield* Fiber.join(message);
        yield* finish;
      }),
    );
  });

  it.effect("waits for the connection when Expo's fetch drops an answer it was still reading", () =>
    Effect.gen(function* () {
      const { fetch } = yield* Graph;
      fetch.mockResolvedValue(
        new Response(
          new ReadableStream({
            start: (controller) => controller.error(new Error("Fetch request has been canceled")),
          }),
        ),
      );
      const failed = yield* Effect.flip(askGraph(S.Unknown, ME, "/me/messages"));
      expect(failed).toMatchObject({ _tag: "ProviderOffline" });
    }),
  );

  it.effect(
    "waits for the connection when the iPhone can't reach Microsoft to refresh the sign-in",
    () =>
      Effect.gen(function* () {
        const { getAccessToken } = yield* Graph;
        getAccessToken.mockReturnValue(
          Effect.fail(
            new Error("Couldn't reach Microsoft to refresh the sign-in: network error -1005."),
          ),
        );
        const failed = yield* Effect.flip(askGraph(S.Unknown, ME, "/me/messages"));
        expect(failed).toMatchObject({ _tag: "ProviderOffline" });
      }),
  );

  it.effect.each(["gateway", "network", "stalled body"])(
    "doesn't replay a background send on a %s failure",
    (failure) =>
      Effect.gen(function* () {
        const { fetch } = yield* Graph;
        fetch.mockImplementation(async () => {
          if (failure === "network") throw new TypeError("fetch failed");
          if (failure === "stalled body") return new Response(new ReadableStream());
          return new Response("", { status: 503 });
        });
        const send = askGraph(S.Unknown, ME, "/me/messages/message/send", {
          method: "POST",
          onUncertain: (cause) => new SendUncertain({ cause }),
          lane: "sync",
        });
        const result = yield* Effect.forkChild(Effect.flip(send));
        yield* TestClock.adjust(90_000);
        expect(yield* Fiber.join(result)).toBeInstanceOf(SendUncertain);
        expect(fetch).toHaveBeenCalledOnce();
      }),
  );

  it.effect("checks mailbox ownership before sending with a delayed access token", () =>
    Effect.gen(function* () {
      const { fetch, getAccessToken } = yield* Graph;
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      fetch.mockResolvedValue(new Response(""));
      getAccessToken.mockReturnValue(
        Effect.gen(function* () {
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(release);
          return "token";
        }),
      );
      const send = askGraph(S.Unknown, ME, "/me/messages/message/send", {
        method: "POST",
        onUncertain: (cause) => new SendUncertain({ cause }),
      });
      const result = yield* Effect.forkChild(Effect.flip(send));
      yield* Deferred.await(started);
      yield* closeMailbox(ME);
      yield* Deferred.succeed(release, undefined);
      expect(yield* Fiber.join(result)).toBeInstanceOf(Error);
      expect(fetch).not.toHaveBeenCalled();
    }),
  );
});

describe("Graph failures", () => {
  it("retries a gateway's failure later, as it does a throttle", () => {
    expect(graphFailure(504, "UnknownError", "")).toMatchObject({ _tag: "ProviderTimedOut" });
    expect(graphFailure(502, "", "")).toMatchObject({ _tag: "ProviderOffline" });
    expect(graphFailure(503, "", "")).toMatchObject({ _tag: "ProviderRateLimited" });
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
