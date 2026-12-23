import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { setPlatform, type Platform } from "@otter/runtime/platform";
import { listHistory } from "./history.ts";
import { CurrentLane } from "@otter/runtime/connections/requests";

const PRECONDITION = {
  status: 400,
  body: {
    error: {
      code: 400,
      message: "Precondition check failed.",
      errors: [{ message: "Precondition check failed.", reason: "failedPrecondition" }],
      status: "FAILED_PRECONDITION",
    },
  },
};

let replies: { status: number; body: unknown }[];
let calls: string[];

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  replies = [];
  calls = [];
  setPlatform({
    google: { getAccessToken: async () => "token" },
    log: () => {},
  } as unknown as Platform);
  vi.stubGlobal("fetch", async (url: string) => {
    calls.push(new URL(url).pathname.replace("/gmail/v1/users/me", ""));
    const reply = replies.shift() ?? { status: 200, body: {} };
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function syncHistory() {
  return Effect.runPromise(
    listHistory("me@example.com", "1000").pipe(Effect.provideService(CurrentLane, "sync")),
  );
}

describe("Gmail history feed", () => {
  it("retries the feed when Gmail answers failedPrecondition for a moment", async () => {
    replies.push(PRECONDITION, { status: 200, body: { historyId: "1042", history: [] } });

    const page = syncHistory();
    await vi.runAllTimersAsync();

    expect(await page).toEqual({ historyId: "1042", history: [] });
    expect(calls).toEqual(["/history", "/history"]);
  });

  it("still fails, as itself, when Gmail keeps refusing the feed", async () => {
    replies.push(PRECONDITION, PRECONDITION, PRECONDITION, PRECONDITION);

    const page = syncHistory().catch((err: unknown) => err);
    await vi.runAllTimersAsync();

    const err = await page;
    expect(String(err)).toContain("Gmail API error: 400");
    expect(err).toMatchObject({ _tag: "ProviderRefused", code: "failedPrecondition" });
    expect(calls).toHaveLength(4);
  });

  it("leaves other 400s and an expired feed to their callers", async () => {
    replies.push({
      status: 400,
      body: { error: { code: 400, message: "Invalid startHistoryId" } },
    });
    await expect(syncHistory()).rejects.toThrow("400");

    replies.push({ status: 404, body: { error: { code: 404 } } });
    const expired = await syncHistory().catch((err: unknown) => err);
    expect(expired).toMatchObject({ _tag: "ProviderNotFound" });
    expect(calls).toEqual(["/history", "/history"]);
  });
});
