import * as Effect from "effect/Effect";
import * as ManagedRuntime from "effect/ManagedRuntime";
import { backendState, hostLayer, type Platform } from "@otter/core";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { Page } from "./platform";
import type { FromWorker, ToWorker } from "./protocol";

const { rpc, platform } = vi.hoisted(() => ({
  rpc: vi.fn(),
  platform: vi.fn(async (_page: Page) => ({})),
}));
vi.mock("@otter/core", async (original) => ({
  ...(await original<typeof import("@otter/core")>()),
  startCore: async () => ({ rpc }),
}));
vi.mock("./extensions", () => ({ webExtensions: [] }));
vi.mock("./platform", () => ({ webPlatform: platform }));

afterEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function boot() {
  const messages: FromWorker[] = [];
  const worker = Object.assign(new EventTarget(), {
    postMessage: (message: FromWorker) => messages.push(structuredClone(message)),
  });
  vi.stubGlobal("self", worker);
  await import("./worker");
  await vi.waitFor(() => expect(messages).toEqual([{ type: "ready" }]));
  return {
    messages,
    worker,
    page: platform.mock.calls[0]![0],
    send: (data: ToWorker) => worker.dispatchEvent(new MessageEvent("message", { data })),
  };
}

it("keeps the invocation origin across the worker and settles only the matching page request", async () => {
  const { page, send, messages } = await boot();
  const params = { text: "Bonjour" };
  const result = { language: "fr", confidence: 1 };
  rpc.mockImplementationOnce(async ({ id, payload }, respond) => {
    const value = await page.request("detectLanguage", payload, id);
    respond({ _tag: "Exit", requestId: id, exit: { _tag: "Success", value } });
  });
  send({
    type: "rpc",
    message: { _tag: "Request", tag: "translation:detect", id: 45, payload: params, headers: [] },
  });
  await vi.waitFor(() =>
    expect(messages.at(-1)).toEqual({
      type: "request",
      kind: "detectLanguage",
      origin: 45,
      id: 1,
      params,
    }),
  );
  send({ type: "reply", id: 2, error: "unrelated" });
  send({ type: "reply", id: 1, result });
  await vi.waitFor(() =>
    expect(messages.at(-1)).toEqual({
      type: "rpc",
      response: { _tag: "Exit", requestId: 45, exit: { _tag: "Success", value: result } },
    }),
  );
});

it("turns an uncloneable result into an invocation error and reports unreadable requests", async () => {
  const { worker, send, messages } = await boot();
  rpc.mockImplementationOnce(({ id }, respond) =>
    respond({ _tag: "Exit", requestId: id, exit: { _tag: "Success", value: () => {} } }),
  );
  send({
    type: "rpc",
    message: { _tag: "Request", tag: "otter:getState", id: 2, payload: undefined, headers: [] },
  });
  await vi.waitFor(() =>
    expect(messages.at(-1)).toMatchObject({
      type: "rpc",
      response: { requestId: 2, exit: { _tag: "Failure", cause: [{ _tag: "Die" }] } },
    }),
  );
  worker.dispatchEvent(new Event("messageerror"));
  expect(messages.at(-1)).toMatchObject({
    type: "failed",
    error: expect.stringMatching(/request/),
  });
});

it("restores the registered backend when the worker resumes or comes online", async () => {
  const { page, send, worker } = await boot();
  const runtime = ManagedRuntime.make(hostLayer({} as Platform, []));
  const marker = backendState(() => ({}));
  const resumed = vi.fn(() => marker.current());
  const own = await runtime.runPromise(marker);
  expect(own).not.toBe(marker.current());
  const remove = runtime.runSync(Effect.sync(() => page.onResume(resumed)));
  try {
    send({ type: "resume" });
    worker.dispatchEvent(new Event("online"));
    remove();
    send({ type: "resume" });
    expect(resumed).toHaveBeenCalledTimes(2);
    expect(resumed.mock.results[0]!.value).toBe(own);
    expect(resumed.mock.results[1]!.value).toBe(own);
  } finally {
    await runtime.dispose();
  }
});
