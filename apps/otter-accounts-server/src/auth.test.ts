import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vite-plus/test";
import { signInMethods } from "./auth.ts";
import type { Db } from "./store.ts";

/** What Drizzle throws when D1 fails a query, as Sentry recorded it (OTTER-MAIL-RELAY-D). */
const failedQuery = (message: string) => {
  const d1 = new Error(`D1_ERROR: ${message}`, { cause: new Error(message) });
  return new Error('Failed query: select "provider_id" from "account"', { cause: d1 });
};
const internal = () => failedQuery("internal error; reference = e_test");

const accounts = (findMany: () => Promise<{ providerId: string }[]>) =>
  ({ query: { account: { findMany: vi.fn(findMany) } } }) as unknown as Db & {
    query: { account: { findMany: ReturnType<typeof vi.fn> } };
  };

describe("signInMethods", () => {
  it("reads once more when D1 fails the read with a transient error", async () => {
    let calls = 0;
    const db = accounts(async () => {
      if (++calls === 1) throw internal();
      return [{ providerId: "google" }, { providerId: "credential" }];
    });
    await expect(Effect.runPromise(signInMethods(db, "user"))).resolves.toEqual([
      "google",
      "password",
    ]);
    expect(db.query.account.findMany).toHaveBeenCalledTimes(2);
  });

  it("fails with D1's last error when the second read fails too", async () => {
    const last = internal();
    const db = accounts(vi.fn().mockRejectedValueOnce(internal()).mockRejectedValueOnce(last));
    await expect(Effect.runPromise(signInMethods(db, "user"))).rejects.toBe(last);
    expect(db.query.account.findMany).toHaveBeenCalledTimes(2);
  });

  it("doesn't retry a bad query or any other error", async () => {
    for (const error of [failedQuery("no such column: provider_id"), new Error("bug")]) {
      const db = accounts(vi.fn().mockRejectedValue(error));
      await expect(Effect.runPromise(signInMethods(db, "user"))).rejects.toBe(error);
      expect(db.query.account.findMany).toHaveBeenCalledOnce();
    }
  });
});
