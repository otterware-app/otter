import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import { Account } from "@otter/contracts/rpc/account";
import { openClient, defect, type Input, type Respond } from "@otter/contracts/rpc/transport";
import type { PageEffect, PageRequests } from "./protocol";
import {
  ALL_TABS,
  disconnected,
  hostWorker,
  reload,
  type ToHost,
  type ToPage,
} from "./worker-host";

export type PageHandlers = {
  onEvent(channel: string, params: unknown): void;
  onRequest<K extends keyof PageRequests>(
    kind: K,
    params: PageRequests[K]["params"],
  ): Promise<PageRequests[K]["result"]>;
  onEffect(effect: PageEffect): void;
  onFailed(error: string): void;
};

/** The browser must start these actions while the click still counts as a user gesture. */
export type StartedAction = {
  [K in keyof PageRequests]: {
    kind: K;
    result:
      | Promise<PageRequests[K]["result"]>
      | ((params: PageRequests[K]["params"]) => Promise<PageRequests[K]["result"]>);
  };
}[keyof PageRequests];

type Pending = {
  request: Extract<Input, { _tag: "Request" }>;
  respond: Respond;
  started?: StartedAction;
  sent: boolean;
  reject(error: Error): void;
};

const NAME = __DEMO__ ? "otter-mail-demo" : __DEV_DEMO__ ? "otter-mail-dev-demo" : "otter-mail";

export function connectBackend(page: PageHandlers) {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const frame = window;
  let connection = connectTab(page);
  const scope = Scope.makeUnsafe();
  const client = openClient(Account, (message, respond) => connection.rpc(message, respond), scope);

  function close() {
    lifetime.abort();
    connection.close();
    Effect.runFork(Scope.close(scope, Exit.void));
  }

  function restore() {
    const restored = connectTab(page);
    connection = restored;
    restored.resume();
    // A sign-out while this page was frozen stops the account's resume listener.
    void Effect.runPromise(client("otter:getState", undefined)).then(
      (state) => {
        if (signal.aborted || connection !== restored) return;
        page.onEvent("otter:state", state);
        // A frozen tab misses installation changes even when the owner stays signed in.
        if (state.user && state.accountDataId)
          page.onEvent("catalog:changed", { owner: state.accountDataId });
      },
      () => {},
    );
  }

  frame.addEventListener(
    "pagehide",
    (event) => {
      if (!event.persisted) return close();
      // A frozen page cannot serve the other tabs or hear a change of host.
      connection.close();
      frame.addEventListener("pageshow", restore, { once: true, signal });
    },
    { signal },
  );
  return {
    rpc: (message: Input, respond: Respond, started?: StartedAction) =>
      connection.rpc(message, respond, started),
    resume: () => connection.resume(),
    close,
  };
}

/** One tab holds the Web Lock and owns the OPFS database for all tabs. */
function connectTab(page: PageHandlers) {
  const tab = crypto.randomUUID();
  const channel = new BroadcastChannel(NAME);
  const pending = new Map<number, Pending>();
  let hosting: ReturnType<typeof hostWorker> | null = null;
  let host: string | null = null;
  let supportsRpc = false;
  let failure: Error | undefined;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let waiting = false;
  let restart: ReturnType<typeof setTimeout> | undefined;

  function post(message: ToHost | ToPage) {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel has none
    channel.postMessage(message);
  }
  function send(message: ToHost) {
    if (hosting) hosting.receive(message);
    else post(message);
  }

  function rejectAll(error: Error) {
    for (const call of pending.values()) call.reject(error);
    pending.clear();
  }

  function dispatch(id: number, call: Pending) {
    if (host === null) return;
    if (!supportsRpc) {
      pending.delete(id);
      call.reject(new Error(reload));
      return;
    }
    try {
      call.sent = true;
      send({ type: "rpc", host, tab, message: call.request });
    } catch (error) {
      pending.delete(id);
      call.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  async function answer(message: Extract<ToPage, { type: "request" }>) {
    const { id, callId, kind } = message;
    const owner = message.host;
    if (owner === null || owner !== (hosting?.host ?? host)) return;
    const reply = (response: { result?: unknown; error?: string }) => {
      if (signal.aborted || owner !== (hosting?.host ?? host)) return;
      send({ type: "reply", tab, host: owner, id, ...response });
    };
    const call = callId === undefined ? undefined : pending.get(callId);
    if (callId !== undefined && !call) return reply({ error: disconnected });
    try {
      if (call?.started?.kind === kind) {
        const { result } = call.started;
        call.started = undefined;
        reply({
          result: await (typeof result === "function" ? result(message.params as never) : result),
        });
      } else {
        reply({ result: await page.onRequest(kind, message.params as never) });
      }
    } catch (error) {
      reply({ error: error instanceof Error ? error.message : String(error) });
    }
  }

  function receive(message: ToPage | ToHost) {
    switch (message.type) {
      case "response": {
        if (message.tab !== tab || message.host !== host) return;
        const id = Number(message.response.requestId);
        const call = pending.get(id);
        if (message.response._tag === "Exit") pending.delete(id);
        call?.respond(message.response);
        break;
      }
      case "event":
        page.onEvent(message.channel, message.params);
        break;
      case "request":
        if (message.tab === tab) void answer(message);
        break;
      case "effect": {
        const broadcast =
          message.effect.kind === "badge" || message.effect.kind === "dismissNotification";
        if (
          message.tab === tab ||
          (broadcast && (message.tab === ALL_TABS || message.tab === undefined))
        )
          page.onEffect(message.effect);
        break;
      }
      case "failed":
        failure = new Error(message.error);
        host = null;
        rejectAll(failure);
        page.onFailed(message.error);
        break;
      case "host":
        if (message.host === host) return;
        host = message.host;
        supportsRpc = !!message.rpc;
        failure = undefined;
        if (!hosting) void acquire();
        for (const [id, call] of pending) {
          // A write accepted by the previous host may already have reached the provider.
          if (call.sent) {
            pending.delete(id);
            call.reject(
              new Error("Otter reconnected in another tab. Check the result before trying again."),
            );
          } else dispatch(id, call);
        }
        break;
    }
  }

  function deliver(message: ToPage) {
    const target = "tab" in message ? message.tab : undefined;
    if (target !== tab) post(message);
    receive(message);
  }

  channel.addEventListener(
    "message",
    (event: MessageEvent<ToHost | ToPage>) => {
      if (hosting) hosting.receive(event.data);
      else receive(event.data);
    },
    { signal },
  );

  async function runWorker(resetDemo: boolean) {
    host = null;
    try {
      if (resetDemo) {
        const root = await navigator.storage.getDirectory();
        for (const name of [".otter-mail-demo", "demo-files"]) {
          if (signal.aborted) return false;
          await root.removeEntry(name, { recursive: true }).catch(() => {});
        }
      }
      if (signal.aborted) return false;
      const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
      return await new Promise<boolean>((release) => {
        hosting = hostWorker(worker, tab, deliver, (wasReady) => {
          hosting = null;
          release(wasReady);
        });
      });
    } catch (error) {
      if (!signal.aborted)
        deliver({ type: "failed", error: error instanceof Error ? error.message : String(error) });
      return false;
    }
  }

  async function acquire() {
    if (waiting || signal.aborted) return;
    waiting = true;
    clearTimeout(restart);
    let wasReady = false;
    try {
      const resetDemo = __DEMO__ && new URLSearchParams(location.search).has("reset-demo");
      if (resetDemo) history.replaceState(null, "", location.pathname + location.hash);
      wasReady = await navigator.locks.request(NAME + ":backend", { signal }, () =>
        runWorker(resetDemo),
      );
    } catch (error) {
      if (!signal.aborted)
        receive({ type: "failed", error: error instanceof Error ? error.message : String(error) });
    }
    waiting = false;
    if (signal.aborted) return;
    if (host !== null) void acquire();
    else if (wasReady) restart = setTimeout(acquire, 1_000);
  }

  function close() {
    if (signal.aborted) return;
    clearTimeout(restart);
    if (!hosting) post({ type: "depart", tab });
    lifetime.abort();
    hosting?.close();
    channel.close();
    failure = new Error(disconnected);
    rejectAll(failure);
  }

  void acquire();
  post({ type: "hello" });

  return {
    rpc(message: Input, respond: Respond, started?: StartedAction) {
      if (message._tag !== "Request") {
        const id = Number(message.requestId);
        if (host && pending.get(id)?.sent) send({ type: "rpc", host, tab, message });
        if (message._tag === "Interrupt") pending.delete(id);
        return;
      }
      if (started && typeof started.result !== "function") void started.result.catch(() => {});
      const reject = (error: Error) => respond(defect(message.id, error));
      if (failure) return reject(failure);
      const id = Number(message.id);
      const call = { request: message, respond, started, sent: false, reject };
      pending.set(id, call);
      dispatch(id, call);
    },
    resume() {
      if (!signal.aborted) send({ type: "resume" });
    },
    close,
  };
}
