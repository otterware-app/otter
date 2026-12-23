import * as S from "effect/Schema";
import { type StartedAction, connectBackend } from "./backend";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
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
  let nextId = 0;
  function invoke(tag: string, payload?: unknown, started?: StartedAction) {
    return new Promise<unknown>((resolve, reject) => {
      client.rpc(
        { _tag: "Request", id: ++nextId, tag, payload, headers: [] },
        (response) => {
          if (response._tag !== "Exit") return;
          if (response.exit._tag === "Success") return resolve(response.exit.value);
          const reason = response.exit.cause[0];
          reject(reason?._tag === "Die" ? S.decodeUnknownSync(S.Defect())(reason.defect) : reason);
        },
        started,
      );
    });
  }
  return { ...client, ...page, frame, invoke };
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

it("refuses requests to an incompatible host before sending anything", async () => {
  vi.mocked(navigator.locks.request).mockReturnValueOnce(new Promise<never>(() => {}));
  const host = new TestChannel();
  const guest = open();
  host.send({ type: "host", host: "old" });
  for (const name of [
    "gmail:sendMessage",
    "otterDrive:uploadPicked",
    "connections:connect",
    "translation:translate",
  ]) {
    await expect(guest.invoke(name)).rejects.toThrow("Reload all open Otter tabs");
  }
  expect(host.received.some((message) => message.type === "rpc")).toBe(false);
});

it("never delivers a late answer to the worker that replaced its host", async () => {
  vi.mocked(navigator.locks.request).mockReturnValueOnce(new Promise<never>(() => {}));
  const host = new TestChannel();
  const guest = open();
  host.send({ type: "host", host: "first", rpc: true });
  let finish!: (value: typeof translated) => void;
  guest.onRequest.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const result = guest.invoke("translation:translate", input);
  const call = host.received.find((message) => message.type === "rpc")!;
  host.send({
    type: "request",
    host: "first",
    tab: call.tab,
    id: 1,
    kind: "translate",
    params: translation,
  });
  host.send({ type: "host", host: "next", rpc: true });
  await expect(result).rejects.toThrow("Check the result");
  finish(translated);
  await Promise.resolve();
  expect(host.received.some((message) => message.type === "reply")).toBe(false);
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
    type: "rpc",
    tab: request.tab,
    host: "previous",
    message: { _tag: "Request", id: 1, tag: "gmail:sendMessage" },
  });
  expect(worker.log).toHaveLength(2);
  worker.send({
    type: "rpc",
    response: { _tag: "Exit", requestId: 1, exit: { _tag: "Success", value: translated } },
  });
  await expect(result).resolves.toEqual(translated);
  expect(vi.getTimerCount()).toBe(0);
});

it("bounds a page request when the guest vanishes", async () => {
  open();
  const guest = new TestChannel();
  const worker = workers[0]!;
  worker.send({ type: "ready" });
  const host = guest.received.find((m) => m.type === "host")!.host;
  guest.send({
    type: "rpc",
    tab: "lost",
    host,
    message: { _tag: "Request", id: 1, tag: "translation:translate", payload: input, headers: [] },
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
  for (const id of [3, 2, 1])
    worker.send({
      type: "rpc",
      response: { _tag: "Exit", requestId: id, exit: { _tag: "Success", value: id } },
    });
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
    worker.send({
      type: "rpc",
      response: { _tag: "Exit", requestId: origin, exit: { _tag: "Success", value: email } },
    });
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
  expect(replacement.log[0]).toMatchObject({ type: "rpc", message: { tag: "gmail:listAccounts" } });
  replacement.send({
    type: "rpc",
    response: { _tag: "Exit", requestId: 1, exit: { _tag: "Success", value: [] } },
  });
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
  const state = {
    user: { id: "alice", name: null, picture: null, email: "test@example.com" },
    realtime: "live",
    accountDataId: "copy-a",
  };
  worker.send({ type: "event", channel: "catalog:changed", params: { owner: "copy-a" } });
  expect(guest.onEvent).not.toHaveBeenCalled();
  guest.frame.dispatchEvent(persisted("pageshow"));
  expect(worker.log.at(-1)).toMatchObject({ type: "rpc", message: { tag: "otter:getState" } });
  worker.send({
    type: "rpc",
    response: { _tag: "Exit", requestId: 1, exit: { _tag: "Success", value: state } },
  });
  await vi.advanceTimersByTimeAsync(0);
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
  replacement.send({
    type: "event",
    channel: "otter:state",
    params: { user: null, realtime: "off" },
  });
  expect(host.onEvent).not.toHaveBeenCalled();
  host.frame.dispatchEvent(persisted("pageshow"));
  expect(tabs.size).toBe(2);
  expect(replacement.log).toMatchObject([
    { type: "resume" },
    { type: "rpc", message: { tag: "otter:getState" } },
  ]);
  replacement.send({
    type: "rpc",
    response: {
      _tag: "Exit",
      requestId: 1,
      exit: { _tag: "Success", value: { user: null, realtime: "off" } },
    },
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(host.onEvent).toHaveBeenCalledExactlyOnceWith("otter:state", {
    user: null,
    realtime: "off",
  });
  expect(guest.onEvent).toHaveBeenCalledOnce();
  const read = host.invoke("gmail:listAccounts");
  replacement.send({
    type: "rpc",
    response: { _tag: "Exit", requestId: 2, exit: { _tag: "Success", value: [] } },
  });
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
