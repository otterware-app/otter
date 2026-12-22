import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { setPlatform, type Platform } from "@otter/runtime/platform";
import { detailOf, mapMessageSummary } from "./decode.ts";
import { errorKind } from "./errors.ts";
import { getMessage } from "./messages.ts";

let reply: { status: number; body: unknown };

beforeEach(() => {
  let current: unknown;
  setPlatform({
    google: { getAccessToken: async () => "token" },
    log: () => {},
    asyncContext: () => ({
      run: (value: unknown, fn: () => unknown) => {
        current = value;
        return fn();
      },
      get: () => current,
    }),
  } as unknown as Platform);
  vi.stubGlobal(
    "fetch",
    async () => new Response(JSON.stringify(reply.body), { status: reply.status }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const failure = () =>
  Effect.runPromise(getMessage("me@example.com", "18f0")).catch((err: unknown) => err);

describe("Gmail getMessage", () => {
  it("a message Gmail no longer has is notFound", async () => {
    reply = {
      status: 404,
      body: {
        error: { code: 404, message: "Requested entity was not found.", status: "NOT_FOUND" },
      },
    };
    expect(errorKind(await failure())).toBe("notFound");
  });

  it("other refusals are not", async () => {
    reply = { status: 400, body: { error: { code: 400, message: "Invalid id value" } } };
    expect(errorKind(await failure())).toBeNull();
  });

  it("stops reading an opened message at its deadline", async () => {
    vi.stubGlobal(
      "fetch",
      (_url: string, init: RequestInit) =>
        new Promise((_, reject) =>
          init.signal!.addEventListener("abort", () => reject(init.signal!.reason)),
        ),
    );
    const deadline = new AbortController();
    const steps: string[] = [];
    const opening = Effect.runPromise(
      getMessage("me@example.com", "18f0", {
        signal: deadline.signal,
        mark: (step) => steps.push(step),
      }),
    ).catch((err: unknown) => err);
    await new Promise((resolve) => setTimeout(resolve, 0));
    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    expect(errorKind(await opening)).toBe("network");
    expect(steps).toEqual(["queued", "signedIn"]);
  });

  it("aborts while waiting for an access token without calling fetch", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    setPlatform({
      google: { getAccessToken: () => new Promise<string>(() => {}) },
      log: () => {},
      asyncContext: () => ({
        run: (_value: unknown, fn: () => unknown) => fn(),
        get: () => undefined,
      }),
    } as unknown as Platform);

    const deadline = new AbortController();
    const opening = Effect.runPromise(
      getMessage("me@example.com", "18f0", {
        signal: deadline.signal,
        mark: () => {},
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    await expect(opening).rejects.toThrow("timed out");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not start a forced token refresh when aborted while reading a 401 response body", async () => {
    const getAccessToken = vi.fn(async () => "token");
    setPlatform({
      google: { getAccessToken },
      log: () => {},
      asyncContext: () => ({
        run: (_value: unknown, fn: () => unknown) => fn(),
        get: () => undefined,
      }),
    } as unknown as Platform);

    const deadline = new AbortController();
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => ({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      headers: new Headers(),
      text: () =>
        new Promise<string>((_resolve, reject) =>
          init.signal!.addEventListener("abort", () => reject(init.signal!.reason)),
        ),
    }));

    const opening = Effect.runPromise(
      getMessage("me@example.com", "18f0", {
        signal: deadline.signal,
        mark: () => {},
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    await expect(opening).rejects.toThrow("timed out");
    expect(getAccessToken).toHaveBeenCalledTimes(1);
  });

  it("aborts a stalled 401 forced token refresh immediately", async () => {
    const getAccessToken = vi.fn((_accountId: string, opts?: { forceRefresh?: boolean }) =>
      opts?.forceRefresh ? new Promise<string>(() => {}) : Promise.resolve("stale-token"),
    );
    setPlatform({
      google: { getAccessToken },
      log: () => {},
      asyncContext: () => ({
        run: (_value: unknown, fn: () => unknown) => fn(),
        get: () => undefined,
      }),
    } as unknown as Platform);
    reply = { status: 401, body: { error: { code: 401, message: "Invalid Credentials" } } };

    const deadline = new AbortController();
    const opening = Effect.runPromise(
      getMessage("me@example.com", "18f0", {
        signal: deadline.signal,
        mark: () => {},
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getAccessToken).toHaveBeenCalledTimes(2);

    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    await expect(opening).rejects.toThrow("timed out");
  });

  it("aborts a 429 retry delay immediately and clears the retry timer", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { code: 429, message: "Rate Limit Exceeded" } }), {
          status: 429,
          headers: { "Retry-After": "60" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const deadline = new AbortController();
    const opening = Effect.runPromise(
      getMessage("me@example.com", "18f0", {
        signal: deadline.signal,
        mark: () => {},
      }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    await expect(opening).rejects.toThrow("timed out");
    expect(vi.getTimerCount()).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not call getAccessToken if aborted synchronously before quota acquisition resumes", async () => {
    const getAccessToken = vi.fn(async () => "token");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    setPlatform({
      google: { getAccessToken },
      log: () => {},
      asyncContext: () => ({
        run: (_value: unknown, fn: () => unknown) => fn(),
        get: () => undefined,
      }),
    } as unknown as Platform);

    const deadline = new AbortController();
    const opening = Effect.runPromise(
      getMessage("me@example.com", "18f0", {
        signal: deadline.signal,
        mark: () => {},
      }),
    );
    // Abort synchronously before await acquireQuota resumes on the next microtask.
    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    await expect(opening).rejects.toThrow("timed out");
    expect(getAccessToken).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("Gmail mapMessageSummary", () => {
  it("uses the shared quoted-address rules and keeps Cc for alias matching", () => {
    const row = mapMessageSummary({
      id: "message",
      threadId: "thread",
      payload: {
        headers: [
          { name: "from", value: '"Sam \\"SJ\\", Lee"\r\n <sam@example.test>' },
          { name: "CC", value: "work@example.test" },
        ],
      },
    });
    expect(row).toMatchObject({
      fromName: 'Sam "SJ", Lee',
      fromEmail: "sam@example.test",
      cc: "work@example.test",
    });
  });

  it("keeps the first plain and HTML bodies alongside nested inline attachments", () => {
    const detail = detailOf({
      id: "message",
      threadId: "thread",
      payload: {
        headers: [{ name: "Reply-To", value: "reply@example.test" }],
        parts: [
          {
            mimeType: "multipart/alternative",
            parts: [
              { mimeType: "text/plain", body: { data: "SGVsbG8" } },
              { mimeType: "text/html", body: { data: "PGI+SGVsbG88L2I+" } },
            ],
          },
          { mimeType: "text/plain", body: { data: "VXBkYXRl" } },
          {
            mimeType: "image/png",
            filename: "inline.png",
            headers: [{ name: "content-id", value: "<banner>" }],
            body: { attachmentId: "image", size: 12 },
          },
        ],
      },
    });
    expect(detail).toMatchObject({
      replyTo: "reply@example.test",
      bodyText: "Hello",
      bodyHtml: "<b>Hello</b>",
      hasAttachments: true,
      attachments: [{ id: "image", contentId: "banner", size: 12 }],
    });
  });

  it("guesses attachments from a mixed multipart", () => {
    const summary = (mimeType: string) =>
      mapMessageSummary({ id: "1", threadId: "1", payload: { mimeType, headers: [] } });
    expect(summary("multipart/mixed").hasAttachments).toBe(true);
    expect(summary("multipart/alternative").hasAttachments).toBe(false);
  });
});
