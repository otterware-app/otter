import * as Effect from "effect/Effect";
import { asError } from "./effects.ts";

/** Lets the rest of the thread run (on the phone, the interface) between stretches of work. */
export const yieldThread = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const timedOut = () => new DOMException("The request timed out.", "TimeoutError");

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
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", abort));
  });
  return Effect.raceFirst(aborted, work);
};
