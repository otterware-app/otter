import { defect, type Input, type Output } from "@otter/contracts/rpc/transport";
import { reportLog } from "@otter/shared/error-reports";
import type { FromWorker, PageEffect, PageRequests, ToWorker } from "./protocol";

export const ALL_TABS = "*";
// Older tabs and crashed pages can disappear without sending "depart".
const PAGE_TIMEOUT_MS = 10 * 60_000;

export type ToHost =
  | { type: "hello" }
  | { type: "resume" }
  | { type: "depart"; tab: string }
  | { type: "rpc"; host: string; tab: string; message: Input }
  | {
      type: "reply";
      host?: string;
      tab?: string;
      id: number | string;
      result?: unknown;
      error?: string;
    };

export type ToPage =
  | { type: "host"; host: string; rpc: true }
  | { type: "failed"; tab?: typeof ALL_TABS; error: string }
  | { type: "event"; tab?: typeof ALL_TABS; channel: string; params: unknown }
  | { type: "response"; host: string; tab: string; response: Output }
  | {
      type: "request";
      tab: string;
      host?: string;
      callId?: number;
      id: number | string;
      kind: keyof PageRequests;
      params: unknown;
    }
  | { type: "effect"; tab?: string; effect: PageEffect };

export const disconnected = "The tab that requested this action closed.";
export const reload = "Reload all open Otter tabs before continuing this action.";

export function hostWorker(
  worker: Worker,
  tab: string,
  deliver: (message: ToPage) => void,
  release: (wasReady: boolean) => void,
) {
  const host = crypto.randomUUID();
  const calls = new Map<number, { tab: string; id: number }>();
  const requests = new Map<
    number | string,
    {
      id: number;
      tab: string;
      origin?: number;
      timeout: ReturnType<typeof setTimeout>;
    }
  >();
  let nextId = 1;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let ready = false;
  const post = (message: ToWorker) => worker.postMessage(message, []);
  const announce = () => deliver({ type: "host", host, rpc: true });

  function close(reason?: string) {
    if (signal.aborted) return;
    lifetime.abort();
    worker.terminate();
    for (const request of requests.values()) clearTimeout(request.timeout);
    requests.clear();
    calls.clear();
    release(ready);
    if (reason !== undefined) deliver({ type: "failed", error: reason });
  }

  function finish(key: number | string, response: { result?: unknown; error?: string }) {
    const request = requests.get(key);
    if (!request) return;
    clearTimeout(request.timeout);
    requests.delete(key);
    try {
      post({ type: "reply", id: request.id, result: response.result, error: response.error });
    } catch (error) {
      post({ type: "reply", id: request.id, error: String(error) });
    }
  }

  function cancelRequests(origin: number) {
    for (const [key, request] of requests) {
      if (request.origin === origin) finish(key, { error: disconnected });
    }
  }

  function rpc({ tab, host: to, message }: Extract<ToHost, { type: "rpc" }>) {
    if (!ready) return;
    if (to !== host) return announce();
    if (message._tag !== "Request") {
      for (const [id, call] of calls) {
        if (call.tab === tab && call.id === message.requestId) {
          post({ type: "rpc", message: { ...message, requestId: id } });
          break;
        }
      }
      return;
    }
    const id = nextId++;
    calls.set(id, { tab, id: Number(message.id) });
    try {
      post({ type: "rpc", message: { ...message, id } });
    } catch (error) {
      calls.delete(id);
      deliver({ type: "response", host, tab, response: defect(message.id, error) });
    }
  }

  function acceptReply(message: Extract<ToHost, { type: "reply" }>) {
    const request = requests.get(message.id);
    if (!request) return;
    if (message.host === host && message.tab === request.tab) finish(message.id, message);
  }

  function forgetTab(tab: string) {
    for (const [id, call] of calls) {
      if (call.tab !== tab) continue;
      calls.delete(id);
      post({ type: "rpc", message: { _tag: "Interrupt", requestId: id } });
      cancelRequests(id);
    }
  }

  function receive(message: ToHost | ToPage) {
    if (signal.aborted) return;
    switch (message.type) {
      case "hello":
        if (ready) announce();
        break;
      case "rpc":
        rpc(message);
        break;
      case "reply":
        acceptReply(message);
        break;
      case "resume":
        post({ type: "resume" });
        break;
      case "depart":
        forgetTab(message.tab);
        break;
    }
  }

  function askPage({ origin, id, kind, params }: Extract<FromWorker, { type: "request" }>) {
    const call = origin === undefined ? undefined : calls.get(origin);
    if (origin !== undefined && !call) {
      post({ type: "reply", id, error: disconnected });
      return;
    }
    const target = call?.tab ?? tab;
    const key = id;
    const timeout = setTimeout(
      () => finish(key, { error: "The Otter tab didn't respond in time." }),
      PAGE_TIMEOUT_MS,
    );
    requests.set(key, { id, tab: target, origin, timeout });
    deliver({ type: "request", tab: target, host, callId: call?.id, id: key, kind, params });
  }

  function applyInPage(message: Extract<FromWorker, { type: "effect" }>) {
    const { type: _type, origin, ...effect } = message;
    if (effect.kind === "open" || effect.kind === "download") {
      const target = origin === undefined ? tab : calls.get(origin)?.tab;
      if (target) deliver({ type: "effect", tab: target, effect });
      return;
    }
    deliver({ type: "effect", tab: effect.kind === "notify" ? tab : ALL_TABS, effect });
  }

  function report(entry: Extract<FromWorker, { type: "report" }>) {
    const { level, scope, message, tags, error } = entry;
    reportLog(level, scope, message, tags ? { error, tags } : error);
  }

  function fromWorker({ data: message }: MessageEvent<FromWorker>) {
    switch (message.type) {
      case "ready":
        ready = true;
        announce();
        break;
      case "failed":
        close(message.error);
        break;
      case "rpc": {
        const { response } = message;
        const id = Number(response.requestId);
        const call = calls.get(id);
        if (response._tag === "Exit") {
          calls.delete(id);
          cancelRequests(id);
        }
        if (call)
          deliver({
            type: "response",
            host,
            tab: call.tab,
            response: { ...response, requestId: call.id },
          });
        break;
      }
      case "event":
        deliver({ type: "event", channel: message.channel, params: message.params });
        break;
      case "request":
        askPage(message);
        break;
      case "effect":
        applyInPage(message);
        break;
      case "report":
        report(message);
        break;
    }
  }
  worker.addEventListener("message", fromWorker, { signal });
  worker.addEventListener(
    "error",
    (event) => close(event.message || "Otter's background worker stopped."),
    { signal },
  );
  worker.addEventListener("messageerror", () => close("Otter couldn't read a background reply."), {
    signal,
  });
  return { host, receive, close };
}
