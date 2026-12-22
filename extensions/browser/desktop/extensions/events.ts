import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import { attempt, evaluate } from "@otter/runtime/effects";
import type { ServiceWorkerMain, Session, WebContents } from "electron";

import { getBrowserSession } from "../session.ts";
import { host } from "../host.ts";
import { manifestOf } from "./manifest.ts";

type PageListener = { names: Set<string>; remove: () => void };
type Waiter = {
  worker: Effect.Effect<ServiceWorkerMain | null>;
  listen: () => void;
  cancel: () => void;
};
type Listeners = {
  pages: Map<WebContents, PageListener>;
  worker: Set<string>;
  waiting: Map<string, Waiter>;
  starting?: Fiber.Fiber<ServiceWorkerMain | null>;
  failedAt?: number;
};
const listeners = new Map<string, Listeners>();

function subscriptions(id: string): Listeners {
  let state = listeners.get(id);
  if (!state) {
    state = { pages: new Map(), worker: new Set(), waiting: new Map() };
    listeners.set(id, state);
  }
  return state;
}

export function forgetListeners(id: string) {
  const state = listeners.get(id);
  if (!state) return;
  listeners.delete(id);
  for (const entry of state.pages.values()) entry.remove();
  for (const waiter of state.waiting.values()) waiter.cancel();
}

export function onListen(id: string, name: string, page?: WebContents) {
  const state = subscriptions(id);
  if (!page) {
    state.worker.add(name);
    state.waiting.get(name)?.listen();
    return;
  }
  let entry = state.pages.get(page);
  if (!entry) {
    const remove = () => {
      state.pages.delete(page);
      if (!page.isDestroyed()) page.off("destroyed", remove);
    };
    entry = { names: new Set(), remove };
    state.pages.set(page, entry);
    page.once("destroyed", remove);
  }
  entry.names.add(name);
}

function runningWorker(ses: Session, id: string): ServiceWorkerMain | undefined {
  const scope = "chrome-extension://" + id + "/";
  for (const [versionId, info] of Object.entries(ses.serviceWorkers.getAllRunning())) {
    if (info.scope === scope) return ses.serviceWorkers.getWorkerFromVersionID(Number(versionId));
  }
  return undefined;
}

// A worker can be running before its scripts have registered their listeners.
// Every event of the same kind waits on the same startup, in arrival order.
function waitForListener(
  state: Listeners,
  name: string,
  starting: Fiber.Fiber<ServiceWorkerMain | null>,
) {
  const registered = Deferred.makeUnsafe<void>();
  const ready = Deferred.makeUnsafe<ServiceWorkerMain | null>();
  const wait = Effect.gen(function* () {
    const listen = yield* Effect.forkChild(
      Deferred.await(registered).pipe(
        Effect.timeoutOrElse({ duration: 2000, orElse: () => Effect.void }),
      ),
      { startImmediately: true },
    );
    const target = yield* Fiber.join(starting);
    if (state.starting === starting) state.starting = undefined;
    if (target) yield* Fiber.join(listen);
    return target;
  });
  const worker = Deferred.await(ready);
  const fiber = Effect.runFork(Deferred.into(wait, ready));
  const waiter = {
    worker,
    listen: () => Deferred.doneUnsafe(registered, Effect.void),
    cancel: () => {
      Deferred.doneUnsafe(ready, Effect.succeed(null));
      fiber.interruptUnsafe();
    },
  };
  state.waiting.set(name, waiter);
  fiber.addObserver(() => state.waiting.delete(name));
  return worker;
}

function startWorker(ses: Session, id: string, state: Listeners) {
  return Effect.runFork(
    attempt(() => ses.serviceWorkers.startWorkerForScope("chrome-extension://" + id + "/")).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          if (listeners.get(id) === state) {
            state.failedAt = Date.now();
            host().logger.warn("extensions", "Couldn't start an extension's worker", {
              extensionId: id,
              error: String(error),
            });
          }
          return null;
        }),
      ),
    ),
  );
}

function wakeWorker(id: string, state: Listeners, name: string) {
  const waiting = state.waiting.get(name);
  if (waiting) return waiting.worker;
  const ses = getBrowserSession();
  const running = runningWorker(ses, id);
  if (running) return Effect.succeed(running);
  if (state.failedAt !== undefined && Date.now() - state.failedAt < 60_000)
    return Effect.succeed(null);
  const extension = ses.extensions.getExtension(id);
  if (!extension || !manifestOf(extension).background?.service_worker) return Effect.succeed(null);
  const starting = (state.starting ??= startWorker(ses, id, state));
  return waitForListener(state, name, starting);
}

export function deliver(id: string, name: string, args: unknown[]) {
  const state = subscriptions(id);
  for (const [page, entry] of state.pages) {
    if (!entry.names.has(name)) continue;
    try {
      if (page.isDestroyed() || !page.getURL().startsWith("chrome-extension://" + id + "/")) {
        entry.remove();
        continue;
      }
      page.send("crx:event", name, args);
    } catch {
      entry.remove();
    }
  }
  Effect.runFork(
    evaluate(() => wakeWorker(id, state, name)).pipe(
      Effect.flatten,
      Effect.flatMap((worker) =>
        evaluate(() => {
          if (listeners.get(id) === state) worker?.send("crx:event", name, args);
        }),
      ),
      Effect.catch((error) =>
        Effect.sync(() => {
          if (listeners.get(id) === state)
            host().logger.warn("extensions", "Couldn't deliver an event to an extension's worker", {
              extensionId: id,
              error: String(error),
            });
        }),
      ),
    ),
  );
}

export function emit(make: (id: string) => [string, unknown[]]) {
  for (const [id, state] of listeners) {
    const [name, args] = make(id);
    if (
      state.worker.has(name) ||
      Array.from(state.pages.values()).some((page) => page.names.has(name))
    )
      void deliver(id, name, args);
  }
}
