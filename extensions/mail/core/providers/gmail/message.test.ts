import * as Effect from "effect/Effect";
import { testClock, setTestHttpClient, testHttpClient } from "@otter/runtime/testing";
import { unlessAborted } from "@otter/runtime/pool";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/testing";
import { detailOf, mapMessageSummary } from "./decode.ts";

import { getMessage } from "./messages.ts";

let reply: { status: number; body: unknown };

let time: Awaited<ReturnType<typeof testClock>>;
beforeEach(async () => {
  time = await testClock();
  setTestHost({
    google: { getAccessToken: () => Effect.succeed("token") },
    log: () => {},
  } as unknown as Platform);
  setTestHttpClient(
    testHttpClient(async () => new Response(JSON.stringify(reply.body), { status: reply.status })),
  );
});

afterEach(async () => {
  await time.close();
  setTestHttpClient();
});

const failure = () => time.run(getMessage("me@example.com", "18f0")).catch((err: unknown) => err);

const open = (deadline: AbortController, mark: (step: string) => void = () => {}) =>
  time.run(unlessAborted(getMessage("me@example.com", "18f0", { mark }), deadline.signal));

describe("Gmail getMessage", () => {
  it("a message Gmail no longer has is notFound", async () => {
    reply = {
      status: 404,
      body: {
        error: { code: 404, message: "Requested entity was not found.", status: "NOT_FOUND" },
      },
    };
    expect(await failure()).toMatchObject({ _tag: "ProviderNotFound" });
  });

  it("other refusals are not", async () => {
    reply = { status: 400, body: { error: { code: 400, message: "Invalid id value" } } };
    expect(await failure()).toMatchObject({ _tag: "ProviderRefused" });
  });

  it("stops reading an opened message at its deadline", async () => {
    setTestHttpClient(
      testHttpClient(
        (_url, init = {}) =>
          new Promise((_, reject) =>
            init.signal!.addEventListener("abort", () => reject(init.signal!.reason)),
          ),
      ),
    );
    const deadline = new AbortController();
    const steps: string[] = [];
    const opening = open(deadline, (step) => steps.push(step)).catch((err: unknown) => err);
    await new Promise((resolve) => setTimeout(resolve, 0));
    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    expect(await opening).toMatchObject({ name: "TimeoutError" });
    expect(steps).toEqual(["queued", "signedIn"]);
  });

  it("aborts while waiting for an access token without calling fetch", async () => {
    const fetchMock = vi.fn();
    setTestHttpClient(testHttpClient(fetchMock));
    setTestHost({
      google: { getAccessToken: () => Effect.never },
      log: () => {},
    } as unknown as Platform);

    const deadline = new AbortController();
    const opening = open(deadline);
    await new Promise((resolve) => setTimeout(resolve, 0));
    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    await expect(opening).rejects.toThrow("timed out");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not start a forced token refresh when aborted while reading a 401 response body", async () => {
    const getAccessToken = vi.fn(() => Effect.succeed("token"));
    setTestHost({
      google: { getAccessToken },
      log: () => {},
    } as unknown as Platform);

    const deadline = new AbortController();
    setTestHttpClient(
      testHttpClient(
        async (_url, init = {}) =>
          new Response(
            new ReadableStream({
              start(controller) {
                init.signal!.addEventListener("abort", () => controller.error(init.signal!.reason));
              },
            }),
            { status: 401, statusText: "Unauthorized" },
          ),
      ),
    );

    const opening = open(deadline);
    await new Promise((resolve) => setTimeout(resolve, 0));
    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    await expect(opening).rejects.toThrow("timed out");
    expect(getAccessToken).toHaveBeenCalledTimes(1);
  });

  it("aborts a stalled 401 forced token refresh immediately", async () => {
    const getAccessToken = vi.fn((_accountId: string, opts?: { forceRefresh?: boolean }) =>
      opts?.forceRefresh ? Effect.never : Effect.succeed("stale-token"),
    );
    setTestHost({
      google: { getAccessToken },
      log: () => {},
    } as unknown as Platform);
    reply = { status: 401, body: { error: { code: 401, message: "Invalid Credentials" } } };

    const deadline = new AbortController();
    const opening = open(deadline);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getAccessToken).toHaveBeenCalledTimes(2);

    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    await expect(opening).rejects.toThrow("timed out");
  });

  it("aborts a 429 retry delay immediately and clears the retry timer", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { code: 429, message: "Rate Limit Exceeded" } }), {
          status: 429,
          headers: { "Retry-After": "60" },
        }),
    );
    setTestHttpClient(testHttpClient(fetchMock));

    const deadline = new AbortController();
    const opening = open(deadline);
    await time.adjust(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    await expect(opening).rejects.toThrow("timed out");
    expect(time.pending()).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not call getAccessToken if aborted synchronously before quota acquisition resumes", async () => {
    const getAccessToken = vi.fn(() => Effect.succeed("token"));
    const fetchMock = vi.fn();
    setTestHttpClient(testHttpClient(fetchMock));
    setTestHost({
      google: { getAccessToken },
      log: () => {},
    } as unknown as Platform);

    const deadline = new AbortController();
    const opening = open(deadline);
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
