import * as Effect from "effect/Effect";

/** Preserve provider errors so recovery can still distinguish a refusal from lost confirmation. */
export function asError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause), { cause });
}

export const attempt = <A>(work: (signal: AbortSignal) => PromiseLike<A>) =>
  Effect.tryPromise({ try: work, catch: asError });

export const evaluate = <A>(work: () => A) => Effect.try({ try: work, catch: asError });
