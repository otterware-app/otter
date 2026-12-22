import { reportLog } from "@otter/shared/error-reports";
import type { FromWorker, PageEffect, PageRequests, ToWorker } from "./protocol";

export const ALL_TABS = "*";
// Older tabs and crashed pages can disappear without sending "depart".
const PAGE_TIMEOUT_MS = 10 * 60_000;

export type ToHost =
  | { type: "hello" }
  | { type: "resume" }
  | { type: "depart"; tab: string }
  | { type: "invoke"; host?: string; tab: string; id: number; channel: string; params: unknown }
  | {
      type: "reply";
      host?: string;
      tab?: string;
      id: number | string;
      result?: unknown;
      error?: string;
    };

export type ToPage =
  | { type: "host"; host: string; routed?: true }
  | { type: "failed"; tab?: typeof ALL_TABS; error: string }
  | { type: "event"; tab?: typeof ALL_TABS; channel: string; params: unknown }
  | { type: "result"; tab: string; id: number; result?: unknown; error?: string }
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

// These calls require per-invocation popup routing or the current delivery result shape.
export function needsCurrentPeer(channel: string) {
  return (
    channel === "gmail:sendMessage" ||
    channel === "gmail:scheduleMessage" ||
    channel === "gmail:addAccount" ||
    channel === "gmail:addOutlookAccount" ||
    channel === "todoist:signIn" ||
    channel === "connections:connect" ||
    channel === "connections:reauthorize"
  );
}

function awaitsTaskEvent(params: unknown) {
  return (
    typeof params === "object" &&
    params !== null &&
    "taskId" in params &&
    typeof params.taskId === "string" &&
    params.taskId.length > 0
  );
}

const oneUseId = () => crypto.randomUUID();

export function hostWorker(
  worker: Worker,
  tab: string,
  deliver: (message: ToPage) => void,
  release: (wasReady: boolean) => void,
) {
  const host = crypto.randomUUID();
  const calls = new Map<number, { tab: string; id: number; legacy: boolean }>();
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
  const announce = () => deliver({ type: "host", host, routed: true });

  function close(reason?: string) {
    if (signal.aborted) return;
    lifetime.abort();
    worker.terminate();
    for (const request of requests.values()) clearTimeout(request.timeout);
    requests.clear();
    if (reason !== undefined) {
      for (const call of calls.values()) {
        if (call.legacy) deliver({ type: "result", tab: call.tab, id: call.id, error: reason });
      }
    }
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

  function invoke(message: Extract<ToHost, { type: "invoke" }>) {
    if (!ready) return;
    const legacy = message.host === undefined;
    if (!legacy && message.host !== host) {
      announce();
      return;
    }
    const answer = { type: "result", id: message.id, tab: message.tab } as const;
    const callerNeedsCurrentPeer =
      awaitsTaskEvent(message.params) || needsCurrentPeer(message.channel);
    if (legacy && callerNeedsCurrentPeer) {
      deliver({ ...answer, error: reload });
      return;
    }
    const id = nextId++;
    calls.set(id, { tab: message.tab, id: message.id, legacy });
    try {
      post({ type: "invoke", id, channel: message.channel, params: message.params });
    } catch (error) {
      calls.delete(id);
      deliver({ ...answer, error: String(error) });
    }
  }

  function acceptReply(message: Extract<ToHost, { type: "reply" }>) {
    const request = requests.get(message.id);
    if (!request) return;
    const echoesOnlyItsOneUseId =
      typeof message.id === "string" && message.host === undefined && message.tab === undefined;
    const fromRequestedTab = message.host === host && message.tab === request.tab;
    if (echoesOnlyItsOneUseId || fromRequestedTab) finish(message.id, message);
  }

  function forgetTab(tab: string) {
    for (const [id, call] of calls) {
      if (call.tab !== tab) continue;
      calls.delete(id);
      cancelRequests(id);
    }
  }

  function receive(message: ToHost | ToPage) {
    if (signal.aborted) return;
    switch (message.type) {
      case "hello":
        if (ready) announce();
        break;
      case "invoke":
        invoke(message);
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

  function settleCall({ id, result, error }: Extract<FromWorker, { type: "result" }>) {
    const call = calls.get(id);
    calls.delete(id);
    cancelRequests(id);
    if (call) deliver({ type: "result", tab: call.tab, id: call.id, result, error });
  }

  function askPage({ origin, id, kind, params }: Extract<FromWorker, { type: "request" }>) {
    const call = origin === undefined ? undefined : calls.get(origin);
    if (origin !== undefined && !call) {
      post({ type: "reply", id, error: disconnected });
      return;
    }
    const target = call?.tab ?? tab;
    const key = call?.legacy ? oneUseId() : id;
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
      case "result":
        settleCall(message);
        break;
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
