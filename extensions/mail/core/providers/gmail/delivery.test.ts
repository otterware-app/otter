import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { gate } from "@otter/runtime/testing";
import { closeMailbox } from "@otter/runtime/connections/session";
import { platform, setPlatform, type Platform } from "@otter/runtime/platform";
import { SendUncertain } from "../provider.ts";
import { sendDraft, sendMessage } from "./send.ts";

const account = "me@example.test";
const mail = { to: "team@example.test", subject: "Team", body: "Hello" };

vi.mock("@otter/runtime/connections/account-store", () => ({
  getAccount: () => Effect.succeed({ id: account, email: account, name: "Me" }),
}));

beforeEach(() => {
  setPlatform({
    google: { getAccessToken: async () => "token", bypassGmailQuota: () => true },

    log: vi.fn(),
  } as unknown as Platform);
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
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
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      if (init.method === "POST") return post();
      expect(decodeURIComponent(url)).toContain("rfc822msgid:");
      return search();
    });
    const result = Effect.runPromise(sendMessage(account, mail)).catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    expect(post).toHaveBeenCalledOnce();
    expect(search).toHaveBeenCalledOnce();
    expect(await result).toEqual({ ok: true, messageId: "sent" });
  },
);

it("keeps an ambiguous drafts.send uncertain when Sent is empty", async () => {
  const post = vi.fn(() => new Response("", { status: 500 }));
  vi.stubGlobal("fetch", (_: string, init: RequestInit) =>
    init.method === "POST" ? post() : new Response("{}"),
  );
  const result = Effect.runPromise(sendDraft(account, "draft", mail)).catch(
    (error: unknown) => error,
  );
  await vi.runAllTimersAsync();
  expect(await result).toBeInstanceOf(SendUncertain);
  expect(post).toHaveBeenCalledOnce();
});

it("doesn't submit after the mailbox closes while authorizing", async () => {
  const started = gate(),
    release = gate();
  const post = vi.fn(async () => new Response('{"id":"sent"}'));
  vi.stubGlobal("fetch", post);
  setPlatform({
    ...platform(),
    google: {
      ...platform().google,
      getAccessToken: async () => {
        started.resolve();
        await release.promise;
        return "token";
      },
    },
  });
  const result = Effect.runPromise(sendMessage(account, mail));
  await started.promise;
  await Effect.runPromise(closeMailbox(account));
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
  vi.stubGlobal("fetch", post);
  const result = Effect.runPromise(sendMessage(account, mail)).catch((error: unknown) => error);
  await started.promise;
  await Effect.runPromise(closeMailbox(account));
  release.resolve();
  await vi.runAllTimersAsync();
  expect(await result).toBeInstanceOf(SendUncertain);
  expect(post).toHaveBeenCalledOnce();
});

it("retains a confirmed delivery when the mailbox closes after submission", async () => {
  const started = gate(),
    release = gate();
  const post = vi.fn(async (_url: string, init: RequestInit) => {
    started.resolve();
    await release.promise;
    expect(init.signal?.aborted).toBe(false);
    return new Response('{"id":"sent"}');
  });
  vi.stubGlobal("fetch", post);
  const result = Effect.runPromise(sendMessage(account, mail));
  await started.promise;
  await Effect.runPromise(closeMailbox(account));
  release.resolve();
  expect(await result).toEqual({ ok: true, messageId: "sent" });
  expect(post).toHaveBeenCalledOnce();
});
