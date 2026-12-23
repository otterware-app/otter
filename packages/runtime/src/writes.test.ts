import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { attempt } from "./effects.ts";
import {
  drainWrites,
  settleWrite,
  withinBudget,
  WRITE_BUDGET_MS,
  writesUnderway,
} from "./writes.ts";

function pending<A>() {
  let resolve!: (value: A) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<A>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const broadcast = vi.hoisted(() => vi.fn());
vi.mock("./events.ts", () => ({ broadcast }));

afterEach(() => {
  vi.useRealTimers();
  broadcast.mockClear();
});

it("ends the wait timer as soon as a write completes", async () => {
  vi.useFakeTimers();
  const late = vi.fn();
  const reply = await Effect.runPromise(withinBudget(Effect.succeed(12), late));
  expect(Option.getOrThrow(reply)).toBe(12);
  expect(vi.getTimerCount()).toBe(0);
  expect(writesUnderway()).toBe(false);
  expect(late).not.toHaveBeenCalled();
});

it("reverts a refused write once and leaves failure reporting to its caller", async () => {
  const revert = vi.fn();
  const refused = new Error("Permission denied");
  await expect(
    Effect.runPromise(settleWrite("label", Effect.fail(refused), Effect.sync(revert))),
  ).rejects.toBe(refused);
  expect(revert).toHaveBeenCalledOnce();
  expect(broadcast).not.toHaveBeenCalled();
});

it("keeps a slow write alive, reverts a late failure once and drains before exit", async () => {
  vi.useFakeTimers();
  const work = pending<void>();
  const revert = vi.fn();
  const reply = Effect.runPromise(
    settleWrite(
      "label",
      attempt(() => work.promise),
      Effect.sync(revert),
    ),
  );
  await vi.advanceTimersByTimeAsync(WRITE_BUDGET_MS);
  expect(await reply).toEqual({ ok: true, pending: true });
  expect(writesUnderway()).toBe(true);
  const drained = Effect.runPromise(drainWrites);
  work.reject(new Error("Refused"));
  await drained;
  expect(writesUnderway()).toBe(false);
  expect(revert).toHaveBeenCalledOnce();
  expect(broadcast).toHaveBeenCalledExactlyOnceWith("gmail:write-failed", {
    channel: "label",
    failure: expect.objectContaining({ _tag: "OperationFailed", message: "Refused" }),
  });
});

it("preserves an accepted delivery when the waiting caller disappears", async () => {
  const late = vi.fn();
  const accepted = pending<string>();
  const controller = new AbortController();
  const waiting = Effect.runPromiseExit(
    withinBudget(
      attempt(() => accepted.promise),
      late,
    ),
    { signal: controller.signal },
  );
  controller.abort();
  expect(Exit.isFailure(await waiting)).toBe(true);
  expect(writesUnderway()).toBe(true);
  accepted.resolve("sent");
  await Effect.runPromise(drainWrites);
  expect(late).toHaveBeenCalledOnce();
  expect(late.mock.calls[0][0].value).toBe("sent");
});
