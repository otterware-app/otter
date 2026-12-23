import { SendUncertain, OperationFailed } from "@otter/contracts/failures";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { platform, setPlatform, type Platform } from "../platform.ts";
import { closeMailbox, mailboxSession } from "./session.ts";
import { ProviderFailure, ProviderRateLimited } from "./provider-failure.ts";
import { forgetGraph, askGraph, isCoolingDown, type GraphInit } from "./graph.ts";

const graph = (id: string, path: string, init?: GraphInit) =>
  Effect.runPromise(askGraph(S.Unknown, id, path, init));
const ME = "me@contoso.test";
type Answer = Response | Error;
let tokens: unknown[][];
let sentAt: number[];
let start: number;

const refused = (status: number, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ error: { code: "Code", message: " Why " } }), { status, headers });
const offline = () => new TypeError("fetch failed");

beforeEach(() => {
  vi.useFakeTimers();
  start = Date.now();
  tokens = [];
  sentAt = [];
  setPlatform({
    microsoft: {
      getAccessToken: async (...args: unknown[]) => {
        tokens.push(args);
        return `token-${tokens.length}`;
      },
    },
  } as unknown as Platform);
});

afterEach(() => {
  forgetGraph(ME);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function answers(next: (attempt: number) => Answer) {
  vi.stubGlobal("fetch", async () => {
    sentAt.push(Date.now() - start);
    const answer = next(sentAt.length);
    if (answer instanceof Error) throw answer;
    return answer;
  });
}

async function outcome(init: GraphInit = {}) {
  const result = graph(ME, "/me/messages", init).catch((error: unknown) => error);
  await vi.runAllTimersAsync();
  return result;
}

const thenOk = (failure: () => Answer, failures: number) =>
  answers((attempt) => (attempt <= failures ? failure() : new Response('{"id":"m"}')));

describe("the user's own requests", () => {
  it("retry a throttle at growing delays, then fail", async () => {
    answers(() => refused(429));
    expect(String(await outcome())).toBe(
      "ProviderRateLimited: Microsoft Graph error: 429 Code: Why",
    );
    expect(sentAt).toEqual([0, 1000, 3000, 8000, 18_000]);
    expect(isCoolingDown(ME)).toBe(true);
  });

  it("wait as long as Outlook asks, up to 10 seconds", async () => {
    answers((attempt) =>
      attempt === 1
        ? refused(503, { "Retry-After": "4" })
        : attempt === 2
          ? refused(429, { "Retry-After": "60" })
          : new Response(""),
    );
    expect(await outcome()).toEqual({});
    expect(sentAt).toEqual([0, 4000, 14_000]);
    expect(isCoolingDown(ME)).toBe(true);
  });

  it.each([offline, () => refused(500), () => refused(504), () => refused(404)])(
    "fail at once otherwise",
    async (failure) => {
      thenOk(failure, 1);
      expect(await outcome()).toBeInstanceOf(Error);
      expect(sentAt).toEqual([0]);
    },
  );
});

describe("background requests", () => {
  it("wait out a throttle that doesn't say how long, six times", async () => {
    answers(() => refused(429));
    expect(await outcome({ lane: "sync" })).toMatchObject({ status: 429 });
    expect(sentAt[1]).toBe(30_000);
    expect(sentAt).toHaveLength(7);
  });

  it("back off from an unavailable Outlook, then try it as any other failure", async () => {
    answers(() => refused(503));
    expect(await outcome({ lane: "sync" })).toMatchObject({ status: 503 });
    const gaps = sentAt.slice(1).map((at, i) => at - sentAt[i]!);
    expect(gaps).toEqual([1000, 2000, 4000, 8000, 16_000, 32_000, 1000, 2000, 4000]);
  });

  it("try again three times offline or on a server's failure, counted together", async () => {
    answers((attempt) => (attempt === 2 ? refused(500) : offline()));
    expect(await outcome({ lane: "sync" })).toMatchObject({ _tag: "ProviderOffline" });
    expect(sentAt).toEqual([0, 2000, 4000, 12_000]);
  });

  it("don't repeat a refusal", async () => {
    thenOk(() => refused(400), 1);
    expect(await outcome({ lane: "sync" })).toMatchObject({ status: 400 });
    expect(sentAt).toEqual([0]);
  });
});

it("refreshes a refused token once", async () => {
  answers(() => refused(401));
  expect(await outcome({ lane: "sync" })).toMatchObject({ status: 401 });
  expect(tokens).toEqual([[ME], [ME, { forceRefresh: true }], [ME]]);
  expect(sentAt).toEqual([0, 0]);
});

it("marks each step of an opened message, again for a second try", async () => {
  thenOk(() => refused(429), 1);
  const mark = vi.fn();
  const opened = { signal: new AbortController().signal, mark };
  expect(await outcome({ opened })).toEqual({ id: "m" });
  const tried = ["queued", "signedIn", "answered"];
  expect(mark.mock.calls.flat()).toEqual([...tried, ...tried, "read"]);
});

describe("a request that may have taken effect", () => {
  const uncertain = new SendUncertain();
  const send = (lane?: "sync") =>
    outcome({ method: "POST", onUncertain: () => uncertain, ...(lane && { lane }) });

  it.each([offline, () => refused(408), () => refused(500), () => refused(503)])(
    "is never repeated",
    async (failure) => {
      thenOk(failure, 1);
      expect(await send("sync")).toBe(uncertain);
      expect(sentAt).toEqual([0]);
    },
  );

  it("is uncertain when its answer can't be read", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: true, text: () => Promise.reject(offline()) }));
    expect(await send()).toBe(uncertain);
  });

  it.each([400, 429])("fails for certain when refused with %s", async (status) => {
    thenOk(() => refused(status), 1);
    expect(await send("sync")).toMatchObject({ status });
    expect(sentAt).toEqual([0]);
  });

  it("is sent again with a new token, having been refused the first time", async () => {
    thenOk(() => refused(401), 1);
    expect(await send()).toEqual({ id: "m" });
  });
});

it("never starts a request once its mailbox has closed, however late in signing in", async () => {
  for (let turns = 0; turns < 12; turns++) {
    const mailbox = mailboxSession(ME);
    const openWhenSent: boolean[] = [];
    vi.stubGlobal("fetch", async () => {
      openWhenSent.push(mailbox.current());
      return new Response("{}");
    });
    platform().microsoft!.getAccessToken = async () => {
      void (async () => {
        for (let turn = 0; turn < turns; turn++) await Promise.resolve();
        Effect.runPromise(closeMailbox(ME));
      })();
      return "token";
    };
    await outcome({ method: "POST" });
    expect(openWhenSent).not.toContain(false);
  }
});

it("stops retrying when the caller is superseded", async () => {
  answers(() => refused(429));
  const superseded = new OperationFailed({ message: "superseded" });
  const assertActive = () => {
    if (Date.now() - start >= 3000) throw superseded;
  };
  expect(await outcome({ assertActive })).toBe(superseded);
  expect(sentAt).toEqual([0, 1000]);
});

it("sends text as it is and anything else as JSON", async () => {
  const sent: RequestInit[] = [];
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
    sent.push(init);
    return new Response("");
  });
  await outcome({ method: "POST", body: "bWltZQ==", contentType: "text/plain", prefer: ["x"] });
  await outcome({ method: "POST", body: { a: 1 } });
  await outcome({ headers: { ConsistencyLevel: "eventual" } });
  expect(sent.map(({ method, body, headers }) => ({ method, body, headers }))).toEqual([
    {
      method: "POST",
      body: "bWltZQ==",
      headers: {
        Authorization: "Bearer token-1",
        Prefer: 'IdType="ImmutableId", x',
        "Content-Type": "text/plain",
      },
    },
    {
      method: "POST",
      body: '{"a":1}',
      headers: {
        Authorization: "Bearer token-2",
        Prefer: 'IdType="ImmutableId"',
        "Content-Type": "application/json",
      },
    },
    {
      method: "GET",
      body: undefined,
      headers: {
        ConsistencyLevel: "eventual",
        Authorization: "Bearer token-3",
        Prefer: 'IdType="ImmutableId"',
      },
    },
  ]);
});

it("keeps a rate limit and its retry deadline through a process boundary", async () => {
  answers(() => refused(429, { "Retry-After": "45" }));
  const failure = await outcome();
  expect(failure).toBeInstanceOf(ProviderRateLimited);
  if (!S.is(ProviderRateLimited)(failure)) throw failure;
  const decoded = S.decodeUnknownSync(ProviderFailure)(JSON.parse(JSON.stringify(failure)));
  expect(decoded).toBeInstanceOf(ProviderRateLimited);
  expect(decoded).toMatchObject({
    status: 429,
    code: "Code",
    message: failure.message,
    retryAt: start + sentAt.at(-1)! + 45_000,
  });
});
