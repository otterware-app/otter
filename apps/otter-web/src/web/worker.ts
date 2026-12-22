/// <reference lib="webworker" />

import * as S from "effect/Schema";
import { parseDemoMailboxes } from "@otter/contracts/demo";
import { addDemoAgents, addDemoMailboxes, type Core, startCore, type Platform } from "@otter/core";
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
    resumeListeners.add(listener);
    return () => resumeListeners.delete(listener);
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

async function invoke(core: Core, id: number, channel: string, params: unknown): Promise<void> {
  try {
    post({ type: "result", id, ...(await core.call(channel, params, id)) });
  } catch (error) {
    // Even a result that cannot be cloned must settle the page's invocation.
    post({ type: "result", id, error: error instanceof Error ? error.message : String(error) });
  }
}

const readMe = S.decodeUnknownSync(S.Struct({ user: S.Struct({ email: S.String }) }));

/**
 * `pnpm dev:demo`: this browser is signed in to the demo's Otter account (its
 * first mailbox's address) before core asks who's here, and its mailboxes are
 * added before the page asks for any.
 */
async function startDemo(platform: Platform): Promise<Core> {
  const json = await (await fetch("/__dev/demo-mailboxes")).text();
  const email = parseDemoMailboxes(json)[0]?.email;
  const me = await fetch(`${platform.relayUrl}/v1/me`, { credentials: "include" });
  const signedIn = me.ok && readMe(await me.json()).user.email === email;
  if (email && !signedIn) {
    const response = await fetch(`${platform.relayUrl}/v1/dev/session`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    if (!response.ok) throw new Error(`The relay couldn't sign in ${email} (${response.status}).`);
  }
  const core = await startCore(platform, webExtensions);
  await addDemoMailboxes(json).catch((err: unknown) => console.error("Demo mailboxes:", err));
  const agents = await (await fetch(new URL("/__dev/demo-agents", self.location.href))).text();
  void addDemoAgents(core, agents).catch((err: unknown) => console.error("Demo agents:", err));
  return core;
}

/**
 * `pnpm dev:fake`: the made-up services' agents are scripted, unless the run started local
 * gateways (`--agents`): then the agents are real and connect to them.
 */
async function startFake(platform: Platform): Promise<Core> {
  const agents = import.meta.env.DEV
    ? await (await fetch(new URL("/__dev/demo-agents", self.location.href))).text()
    : "{}";
  if (agents === "{}") {
    const { withFakeAgents } = await import("@otter/core/fake");
    return startCore(platform, withFakeAgents(webExtensions));
  }
  const core = await startCore(platform, webExtensions);
  void addDemoAgents(core, agents).catch((err: unknown) => console.error("Demo agents:", err));
  return core;
}

const ready = webPlatform(page).then(
  __DEV_DEMO__
    ? startDemo
    : __DEMO__
      ? startFake
      : (platform) => startCore(platform, webExtensions),
);

self.addEventListener("message", (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  if (message.type === "invoke") {
    void ready.then(
      (core) => invoke(core, message.id, message.channel, message.params),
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
