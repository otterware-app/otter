import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export { asError, attempt, evaluate } from "@otter/shared/effects";

export type Operations<Contract> = {
  readonly [K in keyof Contract]: Contract[K] extends (...args: infer P) => infer A
    ? (...args: P) => Effect.Effect<A, Error>
    : never;
};

/** The initiating worker call. Browser pickers and downloads must go back to that tab. */
export const RequestOrigin = Context.Reference<number | undefined>("otter/RequestOrigin", {
  defaultValue: () => undefined,
});
