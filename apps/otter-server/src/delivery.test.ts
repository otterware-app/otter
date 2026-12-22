import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { expect, it } from "vite-plus/test";
import { deliverToAll } from "./delivery.ts";

it("delivers a large batch with bounded concurrency, including recipients after a failure", async () => {
  let active = 0,
    peak = 0;
  const recipients = Array.from({ length: 1000 }, (_, i) => i);
  const completed: number[] = [];
  const refusal = new Error("refused");
  const work = deliverToAll(recipients, (recipient) =>
    attempt(async () => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      completed.push(recipient);
      if (recipient === 2) throw refusal;
    }),
  );
  await expect(Effect.runPromise(work)).rejects.toBe(refusal);
  expect(active).toBe(0);
  expect(peak).toBeGreaterThan(1);
  expect(peak).toBeLessThanOrEqual(6);
  expect(completed.sort((a, b) => a - b)).toEqual(recipients);
});
