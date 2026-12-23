import { layer } from "@effect/vitest";
import { describe, expect, vi } from "vite-plus/test";
import { OperationFailed, SendUncertain } from "@otter/contracts/failures";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Result from "effect/Result";
import * as S from "effect/Schema";
import { TestClock } from "effect/testing";
import { nextTurn } from "../pool.ts";
import { Graph, graphLayer, ME } from "./graph-fixture.ts";
import { askGraph, isCoolingDown, type GraphInit } from "./graph.ts";
import { ProviderFailure, ProviderRateLimited } from "./provider-failure.ts";
import { closeMailbox, mailboxSession } from "./session.ts";

type Answer = (attempt: number) => Response | Error;
const refused = (status: number, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error: { code: "Code", message: " Why " } }), { status, headers });
const offline = () => new TypeError("fetch failed");
const thenOk = (failure: () => Response | Error) => (attempt: number) =>
  attempt === 1 ? failure() : new Response('{"id":"m"}');

const messages = (init?: GraphInit) => askGraph(S.Unknown, ME, "/me/messages", init);

const request = Effect.fnUntraced(function* (answer: Answer, init?: GraphInit) {
  const { fetch } = yield* Graph;
  const clock = yield* Clock.Clock;
  const start = yield* Clock.currentTimeMillis;
  const sentAt: number[] = [];
  fetch.mockImplementation(async () => {
    sentAt.push(clock.currentTimeMillisUnsafe() - start);
    const response = answer(sentAt.length);
    if (response instanceof Error) throw response;
    return response;
  });
  const fiber = yield* Effect.forkChild(Effect.result(messages(init)));
  yield* TestClock.adjust("5 minutes");
  const result = yield* Fiber.join(fiber);
  return Result.isSuccess(result)
    ? { sentAt, reply: result.success }
    : { sentAt, failure: result.failure };
});

layer(graphLayer, { buildPerTest: true })((it) => {
  describe("the user's own requests", () => {
    it.effect("retry a throttle at growing delays, then fail", () =>
      Effect.gen(function* () {
        const { failure, sentAt } = yield* request(() => refused(429));
        expect(String(failure)).toBe("ProviderRateLimited: Microsoft Graph error: 429 Code: Why");
        expect(sentAt).toEqual([0, 1000, 3000, 8000, 18_000]);
        expect(isCoolingDown(ME, sentAt.at(-1)!)).toBe(true);
      }),
    );

    it.effect("honor a Retry-After HTTP date against the injected clock", () =>
      Effect.gen(function* () {
        const start = Date.UTC(2026, 11, 23);
        yield* TestClock.setTime(start);
        const headers = { "Retry-After": new Date(start + 6_000).toUTCString() };
        const { reply, sentAt } = yield* request(thenOk(() => refused(429, headers)));
        expect(reply).toEqual({ id: "m" });
        expect(sentAt).toEqual([0, 6_000]);
      }),
    );

    it.effect("wait as long as Outlook asks, up to 10 seconds", () =>
      Effect.gen(function* () {
        const { reply, sentAt } = yield* request((attempt) =>
          attempt === 1
            ? refused(503, { "Retry-After": "4" })
            : attempt === 2
              ? refused(429, { "Retry-After": "60" })
              : new Response(""),
        );
        expect(reply).toEqual({});
        expect(sentAt).toEqual([0, 4000, 14_000]);
        expect(isCoolingDown(ME, sentAt.at(-1)!)).toBe(true);
      }),
    );

    it.effect.each([offline, () => refused(500), () => refused(504), () => refused(404)])(
      "fail at once otherwise",
      (refusal) =>
        Effect.gen(function* () {
          const { failure, sentAt } = yield* request(thenOk(refusal));
          expect(failure).toBeInstanceOf(Error);
          expect(sentAt).toEqual([0]);
        }),
    );
  });

  describe("background requests", () => {
    const sync = (answer: Answer) => request(answer, { lane: "sync" });

    it.effect("wait out a throttle that doesn't say how long, six times", () =>
      Effect.gen(function* () {
        const { failure, sentAt } = yield* sync(() => refused(429));
        expect(failure).toMatchObject({ status: 429 });
        expect(sentAt[1]).toBe(30_000);
        expect(sentAt).toHaveLength(7);
      }),
    );

    it.effect("back off from an unavailable Outlook, then try it as any other failure", () =>
      Effect.gen(function* () {
        const { failure, sentAt } = yield* sync(() => refused(503));
        expect(failure).toMatchObject({ status: 503 });
        const gaps = sentAt.slice(1).map((at, i) => at - sentAt[i]!);
        expect(gaps).toEqual([1000, 2000, 4000, 8000, 16_000, 32_000, 1000, 2000, 4000]);
      }),
    );

    it.effect("try again three times offline or on a server's failure, counted together", () =>
      Effect.gen(function* () {
        const { failure, sentAt } = yield* sync((attempt) =>
          attempt === 2 ? refused(500) : offline(),
        );
        expect(failure).toMatchObject({ _tag: "ProviderOffline" });
        expect(sentAt).toEqual([0, 2000, 4000, 12_000]);
      }),
    );

    it.effect("don't repeat a refusal", () =>
      Effect.gen(function* () {
        const { failure, sentAt } = yield* sync(thenOk(() => refused(400)));
        expect(failure).toMatchObject({ status: 400 });
        expect(sentAt).toEqual([0]);
      }),
    );
  });

  it.effect("refreshes a refused token once", () =>
    Effect.gen(function* () {
      const { getAccessToken } = yield* Graph;
      const { failure, sentAt } = yield* request(() => refused(401), { lane: "sync" });
      expect(failure).toMatchObject({ status: 401 });
      expect(getAccessToken.mock.calls).toEqual([[ME], [ME, { forceRefresh: true }], [ME]]);
      expect(sentAt).toEqual([0, 0]);
    }),
  );

  it.effect("marks each step of an opened message, again for a second try", () =>
    Effect.gen(function* () {
      const mark = vi.fn();
      const { reply } = yield* request(
        thenOk(() => refused(429)),
        { opened: { mark } },
      );
      expect(reply).toEqual({ id: "m" });
      const tried = ["queued", "signedIn", "answered"];
      expect(mark.mock.calls.flat()).toEqual([...tried, ...tried, "read"]);
    }),
  );

  describe("a request that may have taken effect", () => {
    const uncertain = new SendUncertain();
    const send = (answer: Answer, lane?: "sync") =>
      request(answer, { method: "POST", onUncertain: () => uncertain, ...(lane && { lane }) });

    it.effect.each([offline, () => refused(408), () => refused(500), () => refused(503)])(
      "is never repeated",
      (refusal) =>
        Effect.gen(function* () {
          const { failure, sentAt } = yield* send(thenOk(refusal), "sync");
          expect(failure).toBe(uncertain);
          expect(sentAt).toEqual([0]);
        }),
    );

    it.effect("is uncertain when its answer can't be read", () =>
      Effect.gen(function* () {
        const body = new ReadableStream({ start: (controller) => controller.error(offline()) });
        const { failure } = yield* send(() => new Response(body));
        expect(failure).toBe(uncertain);
      }),
    );

    it.effect.each([400, 429])("fails for certain when refused with %s", (status) =>
      Effect.gen(function* () {
        const { failure, sentAt } = yield* send(
          thenOk(() => refused(status)),
          "sync",
        );
        expect(failure).toMatchObject({ status });
        expect(sentAt).toEqual([0]);
      }),
    );

    it.effect("is sent again with a new token, having been refused the first time", () =>
      Effect.gen(function* () {
        const { reply } = yield* send(thenOk(() => refused(401)));
        expect(reply).toEqual({ id: "m" });
      }),
    );
  });

  it.effect("never starts a request once its mailbox has closed, however late in signing in", () =>
    Effect.gen(function* () {
      const { getAccessToken } = yield* Graph;
      const openWhenSent: boolean[] = [];
      for (let turns = 0; turns < 12; turns++) {
        const mailbox = mailboxSession(ME);
        const close = Effect.gen(function* () {
          for (let turn = 0; turn < turns; turn++) yield* nextTurn;
          yield* closeMailbox(ME);
        });
        getAccessToken.mockReturnValue(
          Effect.gen(function* () {
            yield* Effect.forkChild(close, { startImmediately: true });
            return yield* Effect.as(nextTurn, "token");
          }),
        );
        yield* request(
          () => {
            openWhenSent.push(mailbox.current());
            return new Response("{}");
          },
          { method: "POST" },
        );
      }
      expect(openWhenSent).toContain(true);
      expect(openWhenSent).not.toContain(false);
    }),
  );

  it.effect("stops retrying when the caller is superseded", () =>
    Effect.gen(function* () {
      const clock = yield* Clock.Clock;
      const superseded = new OperationFailed({ message: "superseded" });
      const assertActive = () => {
        if (clock.currentTimeMillisUnsafe() >= 3000) throw superseded;
      };
      const { failure, sentAt } = yield* request(() => refused(429), { assertActive });
      expect(failure).toBe(superseded);
      expect(sentAt).toEqual([0, 1000]);
    }),
  );

  it.effect("sends text as it is and anything else as JSON", () =>
    Effect.gen(function* () {
      const { fetch } = yield* Graph;
      fetch.mockImplementation(async () => new Response(""));
      yield* messages({
        method: "POST",
        body: "bWltZQ==",
        contentType: "text/plain",
        prefer: ["x"],
      });
      yield* messages({ method: "POST", body: { a: 1 } });
      yield* messages({ headers: { ConsistencyLevel: "eventual" } });
      expect(
        fetch.mock.calls.map(([, { method, body, headers } = {}]) => ({ method, body, headers })),
      ).toEqual([
        {
          method: "POST",
          body: "bWltZQ==",
          headers: {
            authorization: "Bearer token-1",
            prefer: 'IdType="ImmutableId", x',
            "content-type": "text/plain",
          },
        },
        {
          method: "POST",
          body: '{"a":1}',
          headers: {
            authorization: "Bearer token-2",
            prefer: 'IdType="ImmutableId"',
            "content-type": "application/json",
          },
        },
        {
          method: "GET",
          body: undefined,
          headers: {
            consistencylevel: "eventual",
            authorization: "Bearer token-3",
            prefer: 'IdType="ImmutableId"',
          },
        },
      ]);
    }),
  );

  it.effect("keeps a rate limit and its retry deadline through a process boundary", () =>
    Effect.gen(function* () {
      const { failure, sentAt } = yield* request(() => refused(429, { "Retry-After": "45" }));
      expect(failure).toBeInstanceOf(ProviderRateLimited);
      if (!S.is(ProviderRateLimited)(failure)) throw failure;
      const decoded = S.decodeUnknownSync(ProviderFailure)(JSON.parse(JSON.stringify(failure)));
      expect(decoded).toBeInstanceOf(ProviderRateLimited);
      expect(decoded).toMatchObject({
        status: 429,
        code: "Code",
        message: failure.message,
        retryAt: sentAt.at(-1)! + 45_000,
      });
    }),
  );
});
