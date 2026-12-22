import * as Effect from "effect/Effect";
import { asError } from "./effects.ts";

/** Lets the rest of the thread run (on the phone, the interface) between stretches of work. */
export const yieldThread = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const timedOut = () => new DOMException("The request timed out.", "TimeoutError");

/**
 * A request's deadline, as `AbortSignal.timeout`, whose timer ends with `done`: otherwise it
 * stays for the whole timeout after the answer, and on the phone React Native checks every
 * pending timer at each frame. With `parent`, it also ends when that does.
 */
export function requestTimeout(
  ms: number,
  parent?: AbortSignal,
): { signal: AbortSignal; done: () => void; abort: (reason?: unknown) => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(timedOut()), ms);
  const follow = () => controller.abort(parent?.reason ?? timedOut());
  if (parent?.aborted) follow();
  else parent?.addEventListener("abort", follow);
  const done = () => {
    clearTimeout(timer);
    parent?.removeEventListener("abort", follow);
  };
  return {
    signal: controller.signal,
    done,
    abort: (reason?: unknown) => {
      done();
      if (!controller.signal.aborted) {
        controller.abort(reason ?? new DOMException("The request was cancelled.", "AbortError"));
      }
    },
  };
}

/** React Native's AbortSignal has no `throwIfAborted`. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw signal.reason ?? timedOut();
}

/** Lets an abort made in the turn a request starts win, before anything is asked of anyone. */
export const nextTurn = Effect.promise(() => Promise.resolve());

/** `work`, or `signal`'s reason as soon as it aborts. */
export const unlessAborted = <A, E, R>(
  work: Effect.Effect<A, E, R>,
  signal: AbortSignal | undefined,
): Effect.Effect<A, E | Error, R> => {
  if (!signal) return work;
  const aborted = Effect.callback<never, Error>((resume) => {
    const abort = () => resume(Effect.fail(asError(signal.reason ?? timedOut())));
    signal.addEventListener("abort", abort, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", abort));
  });
  return Effect.suspend(() =>
    signal.aborted
      ? Effect.fail(asError(signal.reason ?? timedOut()))
      : Effect.raceFirst(work, aborted),
  );
};
