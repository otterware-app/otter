import type { ServiceWorkerMain, Session, WebContents } from "electron";

import { getBrowserSession } from "../browser.ts";
import { host } from "../host.ts";
import { manifestOf } from "./manifest.ts";

type PageListener = { names: Set<string>; remove: () => void };
type Waiter = {
  worker: Promise<ServiceWorkerMain | null>;
  listen: () => void;
  cancel: () => void;
};
type Listeners = {
  pages: Map<WebContents, PageListener>;
  worker: Set<string>;
  waiting: Map<string, Waiter>;
  starting?: Promise<ServiceWorkerMain | null>;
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
  starting: Promise<ServiceWorkerMain | null>,
) {
  let resolve!: (worker: ServiceWorkerMain | null) => void;
  const worker = new Promise<ServiceWorkerMain | null>((done) => {
    resolve = done;
  });
  let running: ServiceWorkerMain | undefined;
  let listening = false;
  const finish = (target: ServiceWorkerMain | null) => {
    if (state.waiting.get(name) !== waiter) return;
    clearTimeout(timer);
    state.waiting.delete(name);
    resolve(target);
  };
  const listen = () => {
    listening = true;
    if (running) finish(running);
  };
  const timer = setTimeout(listen, 2000);
  const waiter = { worker, listen, cancel: () => finish(null) };
  state.waiting.set(name, waiter);
  void starting.then((target) => {
    if (state.starting === starting) state.starting = undefined;
    if (!target || listening) finish(target);
    else running = target;
  });
  return worker;
}

async function startWorker(ses: Session, id: string, state: Listeners) {
  try {
    return await ses.serviceWorkers.startWorkerForScope("chrome-extension://" + id + "/");
  } catch (error) {
    if (listeners.get(id) === state) {
      state.failedAt = Date.now();
      host().logger.warn("extensions", "Couldn't start an extension's worker", {
        extensionId: id,
        error: String(error),
      });
    }
    return null;
  }
}

function wakeWorker(id: string, state: Listeners, name: string) {
  const waiting = state.waiting.get(name);
  if (waiting) return waiting.worker;
  const ses = getBrowserSession();
  const running = runningWorker(ses, id);
  if (running) return running;
  if (state.failedAt !== undefined && Date.now() - state.failedAt < 60_000) return null;
  const extension = ses.extensions.getExtension(id);
  if (!extension || !manifestOf(extension).background?.service_worker) return null;
  const starting = (state.starting ??= startWorker(ses, id, state));
  return waitForListener(state, name, starting);
}

export async function deliver(id: string, name: string, args: unknown[]) {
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
  try {
    const worker = await wakeWorker(id, state, name);
    if (listeners.get(id) === state) worker?.send("crx:event", name, args);
  } catch (error) {
    if (listeners.get(id) === state)
      host().logger.warn("extensions", "Couldn't deliver an event to an extension's worker", {
        extensionId: id,
        error: String(error),
      });
  }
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
