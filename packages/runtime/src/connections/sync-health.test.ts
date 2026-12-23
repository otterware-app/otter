import * as Effect from "effect/Effect";
import { testClock } from "../testing.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const error = vi.hoisted(() => vi.fn());
let signedIn = true;

vi.mock("../logger.ts", () => ({ logger: { error } }));
vi.mock("./sign-in-state.ts", () => ({
  isSignedIn: () => signedIn,
}));
vi.mock("./account-store.ts", () => ({
  providerKindOf: (id: string) => (id.endsWith("@icloud.com") ? "imap" : "gmail"),
  imapHostOf: () => "imap.mail.me.com",
}));

import { forgetSyncHealth, STALE_MS, syncFailed, syncSucceeded } from "./sync-health.ts";

let time: Awaited<ReturnType<typeof testClock>>;
const MINUTE = 60_000;

function fail(...args: Parameters<typeof syncFailed>) {
  time.sync(Effect.sync(() => syncFailed(...args)));
}

async function failFor(
  accountId: string,
  ms: number,
  err = new Error("boom"),
  lane: "mail" | "calendar" = "mail",
) {
  for (let t = 0; t <= ms; t += 10 * MINUTE) {
    fail(lane, accountId, err, err.message === "offline" ? "network" : null);
    await time.adjust(10 * MINUTE);
  }
}

beforeEach(async () => {
  time = await testClock();
  error.mockClear();
  signedIn = true;
});
afterEach(() => time.close());

describe("a mailbox that keeps failing to sync", () => {
  it("is reported once, after six hours awake, with its provider", async () => {
    await failFor("a@gmail.com", STALE_MS - 20 * MINUTE);
    expect(error).not.toHaveBeenCalled();
    await failFor("a@gmail.com", 20 * MINUTE);
    expect(error).toHaveBeenCalledOnce();
    const [scope, message, data] = error.mock.calls[0]!;
    expect(scope).toBe("sync-health");
    expect(message).toBe("Mail hasn't synced in 6 hours: a@gmail.com");
    expect(data.error.cause.message).toBe("boom");
    expect(data.tags).toEqual({ provider: "gmail", reason: "error" });

    await failFor("a@gmail.com", STALE_MS);
    expect(error).toHaveBeenCalledOnce();
  });

  it("tags an IMAP mailbox's server", async () => {
    await failFor("b@icloud.com", STALE_MS, new Error("boom"), "calendar");
    expect(error.mock.calls[0]![1]).toBe("Calendar hasn't synced in 6 hours: b@icloud.com");
    expect(error.mock.calls[0]![2].tags).toEqual({
      provider: "imap",
      server: "imap.mail.me.com",
      reason: "error",
    });
  });

  it("starts over after a success", async () => {
    await failFor("c@gmail.com", STALE_MS - 20 * MINUTE);
    syncSucceeded("mail", "c@gmail.com");
    await failFor("c@gmail.com", STALE_MS - 20 * MINUTE);
    forgetSyncHealth("c@gmail.com");
    await failFor("c@gmail.com", STALE_MS - 20 * MINUTE);
    expect(error).not.toHaveBeenCalled();
  });

  it("doesn't count sleep, being offline or signed out", async () => {
    fail("mail", "d@gmail.com", new Error("boom"), null);
    await time.adjust(12 * 60 * MINUTE);
    await failFor("d@gmail.com", STALE_MS - 60 * MINUTE);
    await failFor("d@gmail.com", STALE_MS, new Error("offline"));
    signedIn = false;
    await failFor("d@gmail.com", STALE_MS);
    expect(error).not.toHaveBeenCalled();
  });

  it("doesn't count the time before a failure that's offline", async () => {
    await failFor("e@gmail.com", STALE_MS - 10 * MINUTE);
    fail("mail", "e@gmail.com", new Error("offline"), "network");
    await time.adjust(10 * MINUTE);
    fail("mail", "e@gmail.com", new Error("boom"), null);
    expect(error).not.toHaveBeenCalled();
    await time.adjust(10 * MINUTE);
    fail("mail", "e@gmail.com", new Error("boom"), null);
    expect(error).toHaveBeenCalledOnce();
  });
});
