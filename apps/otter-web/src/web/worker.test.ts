import { afterEach, expect, it, vi } from "vite-plus/test";
import type { Page } from "./platform";
import type { FromWorker, ToWorker } from "./protocol";

const { call, platform } = vi.hoisted(() => ({
  call: vi.fn(),
  platform: vi.fn(async (_page: Page) => ({})),
}));
vi.mock("@otter/core", () => ({ startCore: async () => ({ call }) }));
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
  call.mockImplementationOnce(async (_channel, input, origin) => ({
    result: await page.request("detectLanguage", input, origin),
  }));
  send({ type: "invoke", channel: "translation:detect", id: 45, params });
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
  await vi.waitFor(() => expect(messages.at(-1)).toEqual({ type: "result", id: 45, result }));
});

it("turns an uncloneable result into an invocation error and reports unreadable requests", async () => {
  const { worker, send, messages } = await boot();
  call.mockResolvedValueOnce({ result: () => {} });
  send({ type: "invoke", channel: "otter:getState", id: 2, params: undefined });
  await vi.waitFor(() =>
    expect(messages.at(-1)).toMatchObject({
      type: "result",
      id: 2,
      error: expect.stringMatching(/clone/i),
    }),
  );
  worker.dispatchEvent(new Event("messageerror"));
  expect(messages.at(-1)).toMatchObject({
    type: "failed",
    error: expect.stringMatching(/request/),
  });
});
