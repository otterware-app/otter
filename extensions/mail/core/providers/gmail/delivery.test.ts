import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { testClock, gate, setTestHttpClient, testHttpClient } from "@otter/runtime/testing";
import { closeMailbox } from "@otter/runtime/connections/session";
import { type Platform } from "@otter/runtime/platform";
import { testHost, setTestHost } from "@otter/runtime/testing";
import { SendUncertain } from "../provider.ts";
import { sendDraft, sendMessage } from "./send.ts";

const account = "me@example.test";
const mail = { to: "team@example.test", subject: "Team", body: "Hello" };

vi.mock("@otter/runtime/connections/account-store", () => ({
  getAccount: () => Effect.succeed({ id: account, email: account, name: "Me" }),
}));

let time: Awaited<ReturnType<typeof testClock>>;
beforeEach(async () => {
  time = await testClock();
  setTestHost({
    google: { getAccessToken: () => Effect.succeed("token"), bypassGmailQuota: () => true },

    log: vi.fn(),
  } as unknown as Platform);
});

afterEach(async () => {
  await time.close();
  setTestHttpClient();
});

it.each([
  ["connection loss", () => Promise.reject(new TypeError("fetch failed"))],
  ["platform-specific transport error", () => Promise.reject(new TypeError("Load failed"))],
  ["server error", () => new Response("unavailable", { status: 503 })],
  ["gateway timeout", () => new Response("", { status: 408 })],
  ["truncated reply", () => new Response('{"id":')],
] as const)(
  "checks Sent without replaying a background submission after %s",
  async (_, failure) => {
    const post = vi.fn(failure);
    const search = vi.fn(() => new Response('{"messages":[{"id":"sent"}]}'));
    setTestHttpClient(
      testHttpClient(async (url, init = {}) => {
        if (init.method === "POST") return post();
        expect(decodeURIComponent(String(url))).toContain("rfc822msgid:");
        return search();
      }),
    );
    const result = time.run(sendMessage(account, mail)).catch((error: unknown) => error);
    await time.adjust(90_000);
    expect(post).toHaveBeenCalledOnce();
    expect(search).toHaveBeenCalledOnce();
    expect(await result).toEqual({ ok: true, messageId: "sent" });
  },
);

it("keeps an ambiguous drafts.send uncertain when Sent is empty", async () => {
  const post = vi.fn(() => new Response("", { status: 500 }));
  setTestHttpClient(
    testHttpClient(async (_, init = {}) => (init.method === "POST" ? post() : new Response("{}"))),
  );
  const result = time.run(sendDraft(account, "draft", mail)).catch((error: unknown) => error);
  await time.adjust(90_000);
  expect(await result).toBeInstanceOf(SendUncertain);
  expect(post).toHaveBeenCalledOnce();
});

it("doesn't submit after the mailbox closes while authorizing", async () => {
  const started = gate(),
    release = gate();
  const post = vi.fn(async () => new Response('{"id":"sent"}'));
  setTestHttpClient(testHttpClient(post));
  setTestHost({
    ...testHost(),
    google: {
      ...testHost().google,
      getAccessToken: () =>
        Effect.promise(async () => {
          started.resolve();
          await release.promise;
          return "token";
        }),
    },
  });
  const result = time.run(sendMessage(account, mail));
  await started.promise;
  await time.run(closeMailbox(account));
  release.resolve();
  await expect(result).rejects.toThrow();
  expect(post).not.toHaveBeenCalled();
});

it("doesn't look up a lost submission in a replacement mailbox", async () => {
  const started = gate(),
    release = gate();
  const post = vi.fn(async () => {
    started.resolve();
    await release.promise;
    return new Response("", { status: 503 });
  });
  setTestHttpClient(testHttpClient(post));
  const result = time.run(sendMessage(account, mail)).catch((error: unknown) => error);
  await started.promise;
  await time.run(closeMailbox(account));
  release.resolve();
  await time.adjust(90_000);
  expect(await result).toBeInstanceOf(SendUncertain);
  expect(post).toHaveBeenCalledOnce();
});

it("retains a confirmed delivery when the mailbox closes after submission", async () => {
  const started = gate(),
    release = gate();
  const post = vi.fn(async (_url: RequestInfo | URL, init: RequestInit = {}) => {
    started.resolve();
    await release.promise;
    expect(init.signal?.aborted).toBe(false);
    return new Response('{"id":"sent"}');
  });
  setTestHttpClient(testHttpClient(post));
  const result = time.run(sendMessage(account, mail));
  await started.promise;
  await time.run(closeMailbox(account));
  release.resolve();
  expect(await result).toEqual({ ok: true, messageId: "sent" });
  expect(post).toHaveBeenCalledOnce();
});
