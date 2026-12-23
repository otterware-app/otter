/// <reference lib="webworker" />

import { defect } from "@otter/contracts/rpc/transport";
import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { HttpBody, HttpClient, HttpClientResponse } from "effect/http";
import { parseDemoMailboxes } from "@otter/contracts/demo";
import {
  addDemoAgents,
  addDemoMailboxes,
  bindCallback,
  type Core,
  hostLayer,
  httpClient,
  relayClient,
  startCore,
  type Platform,
} from "@otter/core";
import { serializeError, type ReportTags } from "@otter/shared/error-reports";

import { webExtensions } from "./extensions";
import { webPlatform, type Page } from "./platform";
import type { FromWorker, PageRequests, ToWorker } from "./protocol";

declare const self: DedicatedWorkerGlobalScope;

const post = (message: FromWorker) => self.postMessage(message, []);

let nextRequestId = 1;
const pending = new Map<
  number,
  { resolve: (value: unknown) => void; reject: (error: Error) => void }
>();
const resumeListeners = new Set<() => void>();

const page: Page = {
  request<K extends keyof PageRequests>(
    kind: K,
    params: PageRequests[K]["params"],
    origin?: number,
  ) {
    const id = nextRequestId++;
    return new Promise<PageRequests[K]["result"]>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      try {
        post({ type: "request", id, kind, params, origin });
      } catch (error) {
        pending.delete(id);
        reject(error);
      }
    });
  },
  effect: (effect, origin) => post({ type: "effect", origin, ...effect }),
  broadcast: (channel, params) => post({ type: "event", channel, params }),
  onResume(listener) {
    const resume = bindCallback(listener);
    resumeListeners.add(resume);
    return () => resumeListeners.delete(resume);
  },
  report(level, scope, message, data) {
    if (level === "debug") return;
    const wrapped = data as { error?: unknown; tags?: ReportTags } | null;
    const error = data instanceof Error ? data : wrapped?.error;
    const tags = data instanceof Error ? undefined : wrapped?.tags;
    post({ type: "report", level, scope, message, error: serializeError(error), tags });
  },
};

self.addEventListener("error", (event) =>
  page.report("error", "backend", event.message, event.error),
);
self.addEventListener("unhandledrejection", (event) =>
  page.report("error", "backend", "Unhandled rejection", event.reason),
);
self.addEventListener("messageerror", () =>
  post({ type: "failed", error: "Otter couldn't read a background request." }),
);

const readMe = HttpClientResponse.schemaBodyJson(S.Struct({ user: S.Struct({ email: S.String }) }));

const demoFile = Effect.fnUntraced(function* (name: "demo-mailboxes" | "demo-agents") {
  const client = HttpClient.withScope(yield* httpClient);
  const response = yield* client.get(new URL("/__dev/" + name, self.location.href));
  return yield* response.text;
}, Effect.scoped);

const demoSession = Effect.fnUntraced(function* (relayUrl: string) {
  const json = yield* demoFile("demo-mailboxes");
  const email = parseDemoMailboxes(json)[0]?.email;
  const client = yield* relayClient(relayUrl, "cookie");
  const me = yield* client.get("/v1/me");
  const signedIn = me.status >= 200 && me.status < 300 && (yield* readMe(me)).user.email === email;
  if (email && !signedIn) {
    const response = yield* client.post("/v1/dev/session", {
      body: yield* HttpBody.json({ email }),
    });
    if (response.status < 200 || response.status >= 300)
      return yield* Effect.fail(
        new Error(`The relay couldn't sign in ${email} (${response.status}).`),
      );
  }
  return json;
}, Effect.scoped);

/**
 * `pnpm dev:demo`: this browser is signed in to the demo's Otter account (its
 * first mailbox's address) before core asks who's here, and its mailboxes are
 * added before the page asks for any.
 */
async function startDemo(platform: Platform): Promise<Core> {
  const json = await Effect.runPromise(demoSession(platform.relayUrl));
  const core = await startCore(hostLayer(platform), webExtensions);
  await core
    .runPromise(addDemoMailboxes(json))
    .catch((err: unknown) => console.error("Demo mailboxes:", err));
  const agents = await core.runPromise(demoFile("demo-agents"));
  void core
    .runPromise(addDemoAgents(core, agents))
    .catch((err: unknown) => console.error("Demo agents:", err));
  return core;
}

/**
 * `pnpm dev:fake`: the made-up services' agents are scripted, unless the run started local
 * gateways (`--agents`): then the agents are real and connect to them.
 */
async function startFake(platform: Platform): Promise<Core> {
  const agents = import.meta.env.DEV ? await Effect.runPromise(demoFile("demo-agents")) : "{}";
  if (agents === "{}") {
    const { withFakeAgents } = await import("@otter/core/fake");
    return startCore(hostLayer(platform), withFakeAgents(webExtensions));
  }
  const core = await startCore(hostLayer(platform), webExtensions);
  void core
    .runPromise(addDemoAgents(core, agents))
    .catch((err: unknown) => console.error("Demo agents:", err));
  return core;
}

const ready = webPlatform(page).then(
  __DEV_DEMO__
    ? startDemo
    : __DEMO__
      ? startFake
      : (platform) => startCore(hostLayer(platform), webExtensions),
);

self.addEventListener("message", (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (message.type === "rpc") {
    void ready.then(
      (core) =>
        core.rpc(message.message, (response) => {
          try {
            post({ type: "rpc", response });
          } catch (cause) {
            post({ type: "rpc", response: defect(response.requestId, cause) });
          }
        }),
      () => {},
    );
  } else if (message.type === "reply") {
    const request = pending.get(message.id);
    pending.delete(message.id);
    if (message.error !== undefined) request?.reject(new Error(message.error));
    else request?.resolve(message.result);
  } else if (message.type === "resume") {
    for (const listener of resumeListeners) listener();
  }
});

self.addEventListener("online", () => {
  for (const listener of resumeListeners) listener();
});

ready.then(
  () => post({ type: "ready" }),
  (err: unknown) => {
    page.report("error", "backend", "Core failed to start", err);
    post({ type: "failed", error: err instanceof Error ? err.message : String(err) });
  },
);
