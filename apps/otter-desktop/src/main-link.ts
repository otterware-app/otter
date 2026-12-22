import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { evaluate } from "@otter/shared/effects";
import type { FromBackend, MainEffect, MainRequests } from "./backend-protocol.ts";

export function postToMain(message: FromBackend): void {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a process port has none
  process.parentPort.postMessage(message);
}

let nextRequestId = 1;
const pending = new Map<number, Deferred.Deferred<unknown, Error>>();

export function requestMain<K extends keyof MainRequests>(
  kind: K,
  params: MainRequests[K]["params"],
): Promise<MainRequests[K]["result"]> {
  const id = nextRequestId++;
  const reply = Deferred.makeUnsafe<unknown, Error>();
  pending.set(id, reply);
  return Effect.runPromise(
    evaluate(() => postToMain({ type: "request", id, kind, params })).pipe(
      Effect.andThen(Deferred.await(reply)),
      Effect.ensuring(Effect.sync(() => pending.delete(id))),
    ),
  ) as Promise<MainRequests[K]["result"]>;
}

export function settleRequest(id: number, result: unknown, error?: string): void {
  const request = pending.get(id);
  if (request)
    Deferred.doneUnsafe(
      request,
      error === undefined ? Effect.succeed(result) : Effect.fail(new Error(error)),
    );
}

export function tellMain(effect: MainEffect): void {
  postToMain({ type: "effect", ...effect });
}
