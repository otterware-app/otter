import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import { TestClock } from "effect/testing";
import type { HttpClient } from "effect/http";
import { HttpTransport, clientForFetch } from "./http.ts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { attempt } from "./effects.ts";

export function gate() {
  const ready = Deferred.makeUnsafe<void>();
  return {
    promise: Effect.runPromise(Deferred.await(ready)),
    resolve: () => {
      Deferred.doneUnsafe(ready, Effect.void);
    },
  };
}

/** A function that answers with an Effect, as a test double answers it: with a promise. */
export type Promised<F> = F extends (...args: infer P) => Effect.Effect<infer A, infer _E>
  ? (...args: P) => Promise<A>
  : F;

/** The Effect a caller expects, from a test double written with promises. */
export const answering =
  <P extends unknown[], A>(double: (...args: P) => PromiseLike<A>) =>
  (...args: P) =>
    attempt(async () => double(...args));

export function testHttpClient(fetch: typeof globalThis.fetch) {
  return Effect.runSync(clientForFetch(fetch));
}
export function setTestHttpClient(client?: HttpClient.HttpClient) {
  Effect.runSync(HttpTransport).client = client;
}

let previousRequest: typeof globalThis.fetch | undefined;
export function mockHttp(reply: (url: string, init: RequestInit) => Promise<Response>) {
  const request: typeof globalThis.fetch = (input, init) =>
    reply(input instanceof Request ? input.url : String(input), init ?? {});
  previousRequest = request;
  setTestHttpClient(testHttpClient(request));
  return request;
}
export function mockTransport() {
  const request = previousRequest;
  if (!request) throw new Error("Missing HTTP fixture.");
  return request;
}

export async function testClock() {
  const scope = Scope.makeUnsafe();
  const context = await Effect.runPromise(Scope.provide(Layer.build(TestClock.layer()), scope));
  const run = Effect.runPromiseWith(context);
  const clock = await run(TestClock.testClockWith(Effect.succeed));
  return {
    context,
    clock,
    run,
    sync: Effect.runSyncWith(context),
    adjust: (ms = 0) => run(TestClock.adjust(ms)),
    pending: () => clock.stateUnsafe().sleeps.length,
    close: () => run(Scope.close(scope, Exit.void)),
  };
}

export { setTestHost, testHost, openTestHost, resetTestHost } from "./test-host.ts";
