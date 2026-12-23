import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { expect, it, vi } from "vite-plus/test";
import { gate } from "./testing.ts";
import { jobsByKey } from "./jobs.ts";

it("installs a job before its first instruction and shares the result with callers", async () => {
  const jobs = jobsByKey<string, string>();
  const entered = gate();
  const release = gate();
  const duplicate = vi.fn(() => "stale");
  const work = Effect.gen(function* () {
    const same = yield* jobs.start("a", Effect.sync(duplicate));
    entered.resolve();
    yield* Effect.promise(() => release.promise);
    expect(same).toBe(first);
    return "a";
  });
  const first: Fiber.Fiber<string> = await Effect.runPromise(jobs.start("a", work));
  await entered.promise;
  const second = await Effect.runPromise(jobs.start("a", Effect.sync(duplicate)));
  expect(duplicate).not.toHaveBeenCalled();
  expect(
    await Effect.runPromise(Effect.flatMap(jobs.start("b", Effect.succeed("b")), Fiber.join)),
  ).toBe("b");
  expect([...jobs.keys()]).toEqual(["a"]);
  release.resolve();
  expect(await Effect.runPromise(Fiber.join(second))).toBe("a");
  await Effect.runPromise(jobs.settled);
  expect(jobs.has("a")).toBe(false);
});

it("releases a key on failure or interruption and waits for every outstanding job to settle", async () => {
  const jobs = jobsByKey<string, void, Error>();
  const failed = await Effect.runPromise(jobs.start("a", Effect.fail(new Error("offline"))));
  await expect(Effect.runPromise(Fiber.join(failed))).rejects.toThrow("offline");
  const pending = await Effect.runPromise(jobs.start("a", Effect.never));
  expect(pending).not.toBe(failed);
  const closed = vi.fn();
  const waiting = Effect.runPromise(jobs.settled).then(closed);
  expect(closed).not.toHaveBeenCalled();
  await Effect.runPromise(Fiber.interrupt(pending));
  await waiting;
  expect(closed).toHaveBeenCalledOnce();
  expect(jobs.get("a")).toBeUndefined();
  await Effect.runPromise(Effect.flatMap(jobs.start("a", Effect.void), Fiber.join));
});
