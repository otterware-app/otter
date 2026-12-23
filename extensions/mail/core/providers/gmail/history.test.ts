import { testClock, setTestHttpClient, testHttpClient } from "@otter/runtime/testing";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/testing";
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

let time: Awaited<ReturnType<typeof testClock>>;
beforeEach(async () => {
  time = await testClock();
  replies = [];
  calls = [];
  setTestHost({
    google: { getAccessToken: () => Effect.succeed("token") },
    log: () => {},
  } as unknown as Platform);
  setTestHttpClient(
    testHttpClient(async (url) => {
      calls.push(new URL(String(url)).pathname.replace("/gmail/v1/users/me", ""));
      const reply = replies.shift() ?? { status: 200, body: {} };
      return new Response(JSON.stringify(reply.body), { status: reply.status });
    }),
  );
});

afterEach(async () => {
  await time.close();
  setTestHttpClient();
});

function syncHistory() {
  return time.run(
    listHistory("me@example.com", "1000").pipe(Effect.provideService(CurrentLane, "sync")),
  );
}

describe("Gmail history feed", () => {
  it("retries the feed when Gmail answers failedPrecondition for a moment", async () => {
    replies.push(PRECONDITION, { status: 200, body: { historyId: "1042", history: [] } });

    const page = syncHistory();
    await time.adjust(90_000);

    expect(await page).toEqual({ historyId: "1042", history: [] });
    expect(calls).toEqual(["/history", "/history"]);
  });

  it("still fails, as itself, when Gmail keeps refusing the feed", async () => {
    replies.push(PRECONDITION, PRECONDITION, PRECONDITION, PRECONDITION);

    const page = syncHistory().catch((err: unknown) => err);
    await time.adjust(90_000);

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
