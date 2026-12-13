import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { connectBackend } from "./backend";
import type { FromWorker, ToWorker } from "./protocol";
import type { ToHost, ToPage } from "./worker-host";

const tabs = new Set<TestChannel>();
class TestChannel extends EventTarget {
  received: (ToHost | ToPage)[] = [];
  postMessage = this.send;
  constructor() {
    super();
    tabs.add(this);
    this.addEventListener("message", (e) => this.received.push((e as MessageEvent).data));
  }
  send(message: unknown) {
    for (const other of tabs) {
      if (other !== this)
        other.dispatchEvent(new MessageEvent("message", { data: structuredClone(message) }));
    }
  }
  close() {
    tabs.delete(this);
  }
}

const workers: TestWorker[] = [];
class TestWorker extends EventTarget {
  log: ToWorker[] = [];
  terminate = vi.fn();
  constructor() {
    super();
    workers.push(this);
  }
  postMessage(message: ToWorker) {
    this.log.push(structuredClone(message));
  }
  send(data: FromWorker) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
}

const clients: ReturnType<typeof connectBackend>[] = [];
function open() {
  const frame = new EventTarget();
  vi.stubGlobal("window", frame);
  const page = { onRequest: vi.fn(), onEffect: vi.fn(), onFailed: vi.fn(), onEvent: vi.fn() };
  const client = connectBackend(page);
  clients.push(client);
  return { ...client, ...page, frame };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("Worker", TestWorker);
  vi.stubGlobal("BroadcastChannel", TestChannel);
  let held = false;
  const queue = new Set<() => void>();
  const request = vi.fn(
    <T>(_key: string, { signal }: LockOptions, own: () => Promise<T>) =>
      new Promise<T>((resolve, reject) => {
        function cancel() {
          queue.delete(grant);
          reject(signal?.reason);
        }
        function grant() {
          queue.delete(grant);
          signal?.removeEventListener("abort", cancel);
          held = true;
          void own()
            .then(resolve, reject)
            .finally(() => {
              held = false;
              queue.values().next().value?.();
            });
        }
        if (held) {
          queue.add(grant);
          signal?.addEventListener("abort", cancel);
        } else grant();
      }),
  );
  vi.stubGlobal("navigator", { locks: { request } });
});
afterEach(() => {
  for (const client of clients.splice(0)) client.close();
  workers.length = 0;
  tabs.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const translation = { texts: ["Bonjour"], source: "fr", target: "en" };
const input = { segments: ["Bonjour"], source: "fr", target: "en" };
const translated = { status: "ok", texts: ["Hello"] };

function olderHost() {
  vi.mocked(navigator.locks.request).mockReturnValueOnce(new Promise<never>(() => {}));
  const host = new TestChannel();
  const guest = open();
  host.send({ type: "host", host: "old-host" });
  return { host, guest };
}

it("answers a translation request from an already open host without a host or call ID", async () => {
  const { host, guest } = olderHost();
  guest.onRequest.mockResolvedValue(translated);
  const result = guest.invoke("translation:translate", input);
  const call = host.received.find((m) => m.type === "invoke")!;
  host.send({ type: "request", tab: call.tab, id: 8, kind: "translate", params: translation });
  await Promise.resolve();
  const reply = host.received.at(-1);
  host.send({ type: "result", tab: call.tab, id: call.id, result: translated });
  await expect(result).resolves.toEqual(translated);
  expect(reply).toMatchObject({ type: "reply", id: 8, result: translated });
});

it("accepts an older host's account, badge and failure broadcasts", async () => {
  const { host, guest } = olderHost();
  const state = { user: null };
  host.send({ type: "event", tab: "*", channel: "otter:state", params: state });
  expect(guest.onEvent).toHaveBeenCalledExactlyOnceWith("otter:state", state);
  const effect = { kind: "badge", count: 2 };
  host.send({ type: "effect", tab: "*", effect });
  host.send({ type: "effect", tab: "*", effect: { kind: "download", name: "private" } });
  expect(guest.onEffect).toHaveBeenCalledExactlyOnceWith(effect);
  const read = guest.invoke("otter:getState");
  host.send({ type: "failed", tab: "*", error: "Cache unavailable" });
  await expect(read).rejects.toThrow("Cache unavailable");
});

it("asks to reload instead of guessing which invocation owns a file for an older host", async () => {
  const { host, guest } = olderHost();
  const result = guest.invoke(
    "otterDrive:uploadPicked",
    {},
    { kind: "pickFiles", result: Promise.resolve([]) },
  );
  await expect(result).rejects.toThrow("Reload all open Otter tabs");
  expect(host.received.some((message) => message.type === "invoke")).toBe(false);
  expect(guest.onRequest).not.toHaveBeenCalled();
});

it.each(["gmail:search", "gmail:scheduleMessage"])(
  "rejects an older tab's %s task before its work can run without a completion",
  (channel) => {
    open();
    const guest = new TestChannel();
    const worker = workers[0]!;
    worker.send({ type: "ready" });
    guest.send({
      type: "invoke",
      tab: "old",
      id: 7,
      channel,
      params: { taskId: crypto.randomUUID() },
    });
    expect(guest.received.at(-1)).toMatchObject({
      type: "result",
      id: 7,
      tab: "old",
      error: expect.stringContaining("Reload all open Otter tabs"),
    });
    expect(worker.log.some((m) => m.type === "invoke")).toBe(false);
  },
);

it.each([
  "gmail:sendMessage",
  "gmail:scheduleMessage",
  "connections:connect",
  "connections:reauthorize",
  "todoist:signIn",
])("keeps %s off a host with incompatible delivery or sign-in routing", async (channel) => {
  const { host, guest } = olderHost();
  await expect(guest.invoke(channel, {})).rejects.toThrow("Reload all open Otter tabs");
  expect(host.received.some((m) => m.type === "invoke")).toBe(false);
});

it("rejects an older tab's direct send before submitting it with an incompatible result format", () => {
  open();
  const guest = new TestChannel();
  const worker = workers[0]!;
  worker.send({ type: "ready" });
  guest.send({ type: "invoke", tab: "old", id: 8, channel: "gmail:sendMessage", params: {} });
  expect(guest.received.at(-1)).toMatchObject({
    type: "result",
    tab: "old",
    id: 8,
    error: expect.stringContaining("Reload all open Otter tabs"),
  });
  expect(worker.log.some((m) => m.type === "invoke")).toBe(false);
});

it("accepts the ID-only reply from an older guest and keeps its broadcast address", () => {
  const host = open();
  const guest = new TestChannel();
  const worker = workers[0]!;
  worker.send({ type: "ready" });
  guest.send({
    type: "invoke",
    tab: "old",
    id: 4,
    channel: "translation:translate",
    params: input,
  });
  worker.send({ type: "request", origin: 1, id: 7, kind: "translate", params: translation });
  const request = guest.received.find((m) => m.type === "request")!;
  expect(request).toMatchObject({ tab: "old", kind: "translate" });
  expect(host.onRequest).not.toHaveBeenCalled();
  guest.send({ type: "reply", id: request.id, result: translated });
  expect(worker.log.at(-1)).toEqual({ type: "reply", id: 7, result: translated });
  worker.send({ type: "result", id: 1, result: translated });
  expect(guest.received.at(-1)).toMatchObject({
    type: "result",
    tab: "old",
    id: 4,
    result: translated,
  });
  worker.send({ type: "effect", kind: "dismissNotification", id: "mail" });
  expect(guest.received.at(-1)).toMatchObject({
    type: "effect",
    tab: "*",
    effect: { kind: "dismissNotification" },
  });
  expect(host.onEffect).toHaveBeenCalledOnce();
});

it("does not deliver an old host's late translation to a replacement worker", async () => {
  const { host, guest } = olderHost();
  let finish!: (value: typeof translated) => void;
  guest.onRequest.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  const result = guest.invoke("translation:translate", input);
  const call = host.received.find((m) => m.type === "invoke")!;
  host.send({ type: "request", tab: call.tab, id: 1, kind: "translate", params: translation });
  host.send({ type: "host", host: "replacement", routed: true });
  await expect(result).rejects.toThrow("Check the result");
  finish(translated);
  await Promise.resolve();
  expect(host.received.some((message) => message.type === "reply")).toBe(false);
});

it("settles an older guest's call on a crash and isolates its reply from reused worker IDs", async () => {
  open();
  const guest = new TestChannel();
  function translate(worker: TestWorker) {
    worker.send({ type: "ready" });
    guest.send({
      type: "invoke",
      tab: "old",
      id: 4,
      channel: "translation:translate",
      params: input,
    });
    worker.send({ type: "request", origin: 1, id: 7, kind: "translate", params: translation });
    return guest.received.findLast((m) => m.type === "request")!;
  }
  const first = translate(workers[0]!);
  workers[0]!.dispatchEvent(new Event("error"));
  expect(guest.received.find((m) => m.type === "result")).toMatchObject({
    tab: "old",
    id: 4,
    error: expect.stringMatching(/stopped/),
  });
  await vi.advanceTimersByTimeAsync(1_000);
  const replacement = workers[1]!;
  const next = translate(replacement);
  guest.send({ type: "reply", id: first.id, error: "late" });
  expect(replacement.log).toHaveLength(1);
  guest.send({ type: "reply", id: next.id, result: translated });
  expect(replacement.log.at(-1)).toMatchObject({ type: "reply", id: 7, result: translated });
  expect(vi.getTimerCount()).toBe(0);
});

it("requires the current host and the exact tab for routed replies", async () => {
  open();
  const guest = open();
  const observer = new TestChannel();
  const worker = workers[0]!;
  worker.send({ type: "ready" });
  guest.onRequest.mockResolvedValue(translated);
  const result = guest.invoke("translation:translate", input);
  worker.send({ type: "request", id: 12, origin: 1, kind: "translate", params: translation });
  const request = observer.received.find((m) => m.type === "request")!;
  const invalid = { type: "reply", id: request.id, error: "wrong tab" };
  observer.send(invalid);
  observer.send({ ...invalid, host: request.host, tab: "another" });
  observer.send({ ...invalid, host: "previous", tab: request.tab });
  observer.send({ ...request, tab: "*" });
  observer.send({ ...request, host: "previous" });
  observer.send({ ...request, host: undefined });
  expect(guest.onRequest).toHaveBeenCalledOnce();
  expect(worker.log).toHaveLength(1);
  await Promise.resolve();
  expect(worker.log.at(-1)).toMatchObject({ type: "reply", id: 12, result: translated });
  observer.send({ ...invalid, host: request.host, tab: request.tab });
  observer.send({
    type: "invoke",
    tab: request.tab,
    host: "previous",
    id: 1,
    channel: "gmail:sendMessage",
  });
  expect(worker.log).toHaveLength(2);
  worker.send({ type: "result", id: 1, result: translated });
  await expect(result).resolves.toEqual(translated);
  expect(vi.getTimerCount()).toBe(0);
});

it("bounds a page request when an older guest vanishes without a departure message", async () => {
  open();
  const guest = new TestChannel();
  const worker = workers[0]!;
  worker.send({ type: "ready" });
  guest.send({
    type: "invoke",
    tab: "old",
    id: 1,
    channel: "translation:translate",
    params: input,
  });
  worker.send({ type: "request", origin: 1, id: 7, kind: "translate", params: translation });
  guest.close();
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  expect(worker.log.at(-1)).toMatchObject({
    type: "reply",
    id: 7,
    error: expect.stringMatching(/respond/),
  });
  expect(vi.getTimerCount()).toBe(0);
});

it("routes interleaved file requests and downloads to the exact invocation", async () => {
  const host = open();
  const second = open();
  const worker = workers[0]!;
  worker.send({ type: "ready" });
  const upload = (owner: typeof host, name: string) =>
    owner.invoke(
      "otterDrive:uploadPicked",
      {},
      {
        kind: "pickFiles",
        result: Promise.resolve([{ name, bytes: new Uint8Array(0), mimeType: "text/plain" }]),
      },
    );
  const a = upload(host, "a");
  const b = upload(second, "b");
  const c = upload(host, "c");
  for (const origin of [3, 1, 2]) {
    worker.send({ type: "request", id: 10 + origin, origin, kind: "pickFiles", params: undefined });
    await Promise.resolve();
    expect(worker.log.at(-1)).toMatchObject({
      type: "reply",
      id: 10 + origin,
      result: [{ name: ["a", "b", "c"][origin - 1] }],
    });
  }
  expect(host.onRequest).not.toHaveBeenCalled();
  expect(second.onRequest).not.toHaveBeenCalled();
  worker.send({
    type: "effect",
    kind: "download",
    origin: 2,
    name: "file",
    bytes: new Uint8Array(0),
  });
  expect(host.onEffect).not.toHaveBeenCalled();
  expect(second.onEffect).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ kind: "download", name: "file" }),
  );
  for (const id of [3, 2, 1]) worker.send({ type: "result", id, result: id });
  await expect(Promise.all([a, b, c])).resolves.toEqual([1, 2, 3]);
  worker.send({
    type: "effect",
    kind: "download",
    origin: 2,
    name: "file",
    bytes: new Uint8Array(0),
  });
  expect(second.onEffect).toHaveBeenCalledOnce();
});

it("binds validated consent to the invocation that prepared the popup", async () => {
  const host = open();
  const second = open();
  const worker = workers[0]!;
  worker.send({ type: "ready" });
  const signIn = (caller: typeof host, email: string) =>
    caller.invoke(
      "connections:reauthorize",
      { provider: "google", id: email, services: ["calendar"] },
      {
        kind: "googleSignIn",
        result: async ({ loginHint, services }) => ({
          email: loginHint ?? "",
          name: email,
          picture: null,
          sealed: "fixture",
          accessToken: "fixture",
          expiresIn: 100,
          granted: services,
        }),
      },
    );
  const first = signIn(host, "first");
  const other = signIn(second, "second");
  for (const [origin, email] of [
    [2, "second"],
    [1, "first"],
  ] as const) {
    worker.send({
      type: "request",
      origin,
      id: 10 + origin,
      kind: "googleSignIn",
      params: { loginHint: email, services: ["mail", "calendar"] },
    });
    await Promise.resolve();
    expect(worker.log.at(-1)).toMatchObject({
      type: "reply",
      id: 10 + origin,
      result: { email, name: email, granted: ["mail", "calendar"] },
    });
    worker.send({ type: "result", id: origin, result: email });
  }
  await expect(Promise.all([first, other])).resolves.toEqual(["first", "second"]);
  expect(host.onRequest).not.toHaveBeenCalled();
  expect(second.onRequest).not.toHaveBeenCalled();
});

it("releases the worker's outstanding page requests if the requesting tab closes", async () => {
  const host = open();
  const guest = open();
  const worker = workers[0]!;
  worker.send({ type: "ready" });
  guest.onRequest.mockReturnValue(new Promise(() => {}));
  const result = guest.invoke("todoist:signIn");
  worker.send({
    type: "request",
    origin: 1,
    id: 20,
    kind: "todoistSignIn",
    params: { url: "example" },
  });
  guest.close();
  await expect(result).rejects.toThrow("closed");
  expect(worker.log.at(-1)).toMatchObject({
    type: "reply",
    id: 20,
    error: expect.stringMatching(/closed/),
  });
  worker.send({
    type: "request",
    origin: 1,
    id: 21,
    kind: "todoistSignIn",
    params: { close: true },
  });
  expect(worker.log.at(-1)).toMatchObject({
    type: "reply",
    id: 21,
    error: expect.stringMatching(/closed/),
  });
  expect(host.onRequest).not.toHaveBeenCalled();
});

it("rejects pending and subsequent calls when startup fails", async () => {
  const host = open();
  const guest = open();
  const a = host.invoke("otter:getState");
  const b = guest.invoke("otter:getState");
  const worker = workers[0]!;
  worker.send({ type: "failed", error: "Cache unavailable" });
  for (const promise of [a, b, guest.invoke("otter:getState")])
    await expect(promise).rejects.toThrow("Cache unavailable");
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(host.onFailed).toHaveBeenCalledExactlyOnceWith("Cache unavailable");
  expect(guest.onFailed).toHaveBeenCalledExactlyOnceWith("Cache unavailable");
});

it("hands off the lock on worker loss and rejoins the queue for the next handoff", async () => {
  const host = open();
  const second = open();
  const worker = workers[0]!;
  worker.send({ type: "ready" });
  const write = host.invoke("gmail:sendMessage");
  worker.dispatchEvent(new Event("error"));
  await expect(write).rejects.toThrow("stopped");
  await vi.advanceTimersByTimeAsync(0);
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(workers).toHaveLength(2);
  const replacement = workers[1]!;
  replacement.send({ type: "ready" });
  expect(replacement.log).toEqual([]);
  const read = host.invoke("gmail:listAccounts");
  expect(replacement.log[0]).toMatchObject({ type: "invoke", channel: "gmail:listAccounts" });
  replacement.send({ type: "result", id: 1, result: [] });
  await expect(read).resolves.toEqual([]);
  second.close();
  await vi.advanceTimersByTimeAsync(0);
  expect(replacement.terminate).toHaveBeenCalledOnce();
  expect(workers).toHaveLength(3);
  workers[2]!.send({ type: "ready" });
  expect(workers[2]!.log).toEqual([]);
});

it("never resubmits an in-flight write when the hosting tab closes", async () => {
  const host = open();
  const guest = open();
  workers[0]!.send({ type: "ready" });
  const result = guest.invoke("gmail:sendMessage");
  host.close();
  await vi.advanceTimersByTimeAsync(0);
  const replacement = workers[1]!;
  replacement.send({ type: "ready" });
  await expect(result).rejects.toThrow("Check the result");
  expect(replacement.log).toEqual([]);
});

it("restarts a lost worker for a lone tab without replaying writes or retrying failed startup", async () => {
  const host = open();
  const worker = workers[0]!;
  worker.send({ type: "ready" });
  const write = host.invoke("gmail:sendMessage");
  worker.dispatchEvent(new Event("messageerror"));
  await expect(write).rejects.toThrow("background reply");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(workers).toHaveLength(2);
  const replacement = workers[1]!;
  expect(replacement.log).toEqual([]);
  replacement.send({ type: "failed", error: "Cache unavailable" });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(workers).toHaveLength(2);
  await expect(host.invoke("gmail:listAccounts")).rejects.toThrow("Cache unavailable");
});

const persisted = (type: "pagehide" | "pageshow") =>
  Object.assign(new Event(type), { persisted: true });

it("refreshes local extensions after a frozen tab returns to the same account", async () => {
  const host = open();
  const guest = open();
  const worker = workers[0]!;
  worker.send({ type: "ready" });
  guest.frame.dispatchEvent(persisted("pagehide"));
  const state = { user: { id: "alice" }, accountDataId: "copy-a" };
  worker.send({ type: "event", channel: "catalog:changed", params: { owner: "copy-a" } });
  expect(guest.onEvent).not.toHaveBeenCalled();
  guest.frame.dispatchEvent(persisted("pageshow"));
  expect(worker.log.at(-1)).toMatchObject({ type: "invoke", channel: "otter:getState" });
  worker.send({ type: "result", id: 1, result: state });
  await Promise.resolve();
  expect(guest.onEvent.mock.calls).toEqual([
    ["otter:state", state],
    ["catalog:changed", { owner: "copy-a" }],
  ]);
  host.close();
  guest.close();
});

it("releases the lock before freezing and reconnects on restoration from the back/forward cache", async () => {
  const host = open();
  const guest = open();
  const worker = workers[0]!;
  worker.send({ type: "ready" });
  const write = host.invoke("gmail:sendMessage");
  host.frame.dispatchEvent(persisted("pagehide"));
  await expect(write).rejects.toThrow("closed");
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(tabs.size).toBe(1);
  await vi.advanceTimersByTimeAsync(0);
  const replacement = workers[1]!;
  replacement.send({ type: "ready" });
  expect(replacement.log).toEqual([]);
  replacement.send({ type: "event", channel: "otter:state", params: { user: null } });
  expect(host.onEvent).not.toHaveBeenCalled();
  host.frame.dispatchEvent(persisted("pageshow"));
  expect(tabs.size).toBe(2);
  expect(replacement.log).toMatchObject([
    { type: "resume" },
    { type: "invoke", channel: "otter:getState" },
  ]);
  replacement.send({ type: "result", id: 1, result: { user: null } });
  await Promise.resolve();
  expect(host.onEvent).toHaveBeenCalledExactlyOnceWith("otter:state", { user: null });
  expect(guest.onEvent).toHaveBeenCalledOnce();
  const read = host.invoke("gmail:listAccounts");
  replacement.send({ type: "result", id: 2, result: [] });
  await expect(read).resolves.toEqual([]);
  expect(workers).toHaveLength(2);
  guest.close();
  await vi.advanceTimersByTimeAsync(0);
  expect(workers).toHaveLength(3);
});

it("cancels a frozen guest's queued lock and page request when the connection closes", async () => {
  const host = open();
  const guest = open();
  const worker = workers[0]!;
  worker.send({ type: "ready" });
  guest.onRequest.mockReturnValue(new Promise(() => {}));
  const result = guest.invoke("translation:translate", input);
  worker.send({ type: "request", id: 9, origin: 1, kind: "translate", params: translation });
  guest.frame.dispatchEvent(persisted("pagehide"));
  await expect(result).rejects.toThrow("closed");
  expect(worker.log.at(-1)).toMatchObject({
    type: "reply",
    id: 9,
    error: expect.stringMatching(/closed/),
  });
  guest.close();
  guest.frame.dispatchEvent(persisted("pageshow"));
  host.close();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(tabs.size).toBe(0);
  expect(workers).toHaveLength(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("lets a lock failure reach callers waiting for first paint", async () => {
  vi.mocked(navigator.locks.request).mockRejectedValueOnce(new Error("Lock unavailable"));
  const app = open();
  await expect(app.invoke("otter:getState")).rejects.toThrow("Lock unavailable");
});
