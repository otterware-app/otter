import * as Effect from "effect/Effect";
import { asError, attempt } from "./effects.ts";

export function mapPool<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  return Effect.runPromise(
    Effect.forEach(items, (item, i) => attempt(() => fn(item, i)), { concurrency }),
  );
}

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

/** Rejects once `signal` aborts, with its reason. */
export function whenAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const abort = () => reject(signal.reason ?? timedOut());
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}

/**
 * Awaits `promise`, or rejects immediately if `signal` aborts (invoking `onAbort` once only when
 * the abort happens before the race settles). Always removes its `"abort"` listener in `finally`
 * so a later abort cannot fire stale callbacks on a handed-off connection or retain listeners.
 */
export async function raceAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  onAbort?: () => void,
): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    void promise.catch(() => {});
    onAbort?.();
    throw signal.reason ?? timedOut();
  }
  let settled = false;
  let listener: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    listener = () => {
      if (settled) return;
      settled = true;
      onAbort?.();
      reject(signal.reason ?? timedOut());
    };
    signal.addEventListener("abort", listener, { once: true });
  });
  void promise.catch(() => {});
  try {
    const value = await Promise.race([promise, aborted]);
    settled = true;
    return value;
  } finally {
    settled = true;
    if (listener) signal.removeEventListener("abort", listener);
  }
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

/** Waits `ms`, or rejects immediately when `signal` aborts, clearing the timer and listener. */
export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason ?? timedOut());
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? timedOut());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
