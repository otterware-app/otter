import * as Effect from "effect/Effect";
import { testClock } from "@otter/runtime/testing";
import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/test-host";
import { realtime } from "@otter/runtime/identity/realtime";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  private listeners = new Map<string, ((event: unknown) => void)[]>();

  constructor() {
    FakeSocket.all.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  send(text: string): void {
    this.sent.push(text);
  }

  close(): void {
    this.readyState = 3;
    for (const listener of this.listeners.get("close") ?? []) listener({ code: 1000 });
  }

  open(): void {
    this.readyState = FakeSocket.OPEN;
    for (const listener of this.listeners.get("open") ?? []) listener({});
  }

  receive(data: string): void {
    for (const listener of this.listeners.get("message") ?? []) listener({ data });
  }
}

let resumeListener: (() => void) | null = null;
let presenceListener: ((active: boolean) => void) | null = null;
let time: Awaited<ReturnType<typeof testClock>>;
let connection: Effect.Success<typeof realtime>;

vi.mock("@otter/runtime/identity/otter-account", () => ({
  getOtterUser: () => ({ id: "user" }),
  getSessionToken: () => "token",
}));
beforeEach(async () => {
  time = await testClock();
  FakeSocket.all = [];
  presenceListener = null;
  vi.stubGlobal("WebSocket", FakeSocket);
  setTestHost({
    kind: "desktop",
    log: vi.fn(),
    relayUrl: "http://relay.test",
    onResume: (listener: () => void) => {
      resumeListener = listener;
      return () => {
        resumeListener = null;
      };
    },
    onPresence: (listener: (active: boolean) => void) => {
      presenceListener = listener;
      return () => {
        presenceListener = null;
      };
    },
  } as unknown as Platform);
  connection = time.sync(realtime);
});

const watching = (session: string | null, active = false, device = "desktop") =>
  JSON.stringify({ type: "watching", session, active, device });

afterEach(async () => {
  connection.stop();
  await time.close();
  vi.unstubAllGlobals();
});

it("tells the relay the agent session a focused window shows, desktop activity, sent origin, and resolved asks", async () => {
  const { noteAgentResolved, noteAgentSent, setWatching, setWindowPresence, start, stop } =
    connection;
  start({ onConnected() {}, onEvent() {}, onStateChange() {}, onRefused() {} });
  const socket = FakeSocket.all.at(-1)!;

  setWatching("window-a", "agent:main:otter-mail:1");
  expect(socket.sent).toEqual([]);
  socket.open();
  expect(socket.sent).toEqual([watching("agent:main:otter-mail:1")]);

  setWatching("window-b", null);
  expect(socket.sent).toHaveLength(1);

  await time.adjust(30_000);
  expect(socket.sent.slice(1)).toEqual(["ping", watching("agent:main:otter-mail:1")]);
  socket.receive("pong");

  presenceListener?.(true);
  setWatching("window-a", null);
  expect(socket.sent.at(-1)).toBe(watching(null, true));

  noteAgentSent("agent:main:otter-mail:1");
  expect(JSON.parse(socket.sent.at(-1)!)).toMatchObject({
    type: "sent",
    session: "agent:main:otter-mail:1",
    device: "desktop",
    at: expect.any(Number),
  });
  noteAgentResolved("agent:main:otter-mail:1", "question:q-1");
  expect(socket.sent.at(-1)).toBe(
    JSON.stringify({ type: "resolved", session: "agent:main:otter-mail:1", id: "question:q-1" }),
  );

  await time.adjust(30_000);
  expect(socket.sent.slice(-2)).toEqual(["ping", watching(null, true)]);
  socket.receive("pong");

  presenceListener?.(false);
  expect(socket.sent.at(-1)).toBe(watching(null, false));
  await time.adjust(30_000);
  expect(socket.sent.slice(-2)).toEqual([watching(null, false), "ping"]);
  socket.receive("pong");

  setWindowPresence("tab-1", true);
  expect(socket.sent.at(-1)).toBe(watching(null, true));
  await time.adjust(30_000);
  socket.receive("pong");
  expect(socket.sent.at(-1)).toBe(watching(null, true));
  await time.adjust(30_000);
  socket.receive("pong");
  expect(socket.sent.at(-1)).toBe(watching(null, true));
  await time.adjust(30_000);
  socket.receive("pong");
  expect(socket.sent.at(-1)).toBe(watching(null, false));
  await time.adjust(30_000);
  socket.receive("pong");
  expect(socket.sent.at(-1)).toBe("ping");
  stop();
});

it("replaces a silent connection and ignores messages from the old socket", async () => {
  const { start } = connection;
  const event = vi.fn();
  start({ onConnected() {}, onEvent: event, onStateChange() {}, onRefused() {} });
  const first = FakeSocket.all.at(-1)!;
  first.open();
  await time.adjust(42_000);
  expect(first.readyState).toBe(3);
  expect(FakeSocket.all).toHaveLength(2);
  first.receive('{"type":"accounts"}');
  expect(event).not.toHaveBeenCalled();
  FakeSocket.all.at(-1)!.open();
  FakeSocket.all.at(-1)!.receive('{"type":"accounts"}');
  expect(event).toHaveBeenCalledTimes(1);
});

it("cancels retries and clears the previous session on sign-out", async () => {
  const { start, setWatching, stop } = connection;
  const refused = vi.fn();
  const handlers = { onConnected() {}, onEvent() {}, onStateChange() {}, onRefused: refused };
  start(handlers);
  setWatching("tab", "old-session");
  FakeSocket.all.at(-1)!.close();
  await time.adjust(0);
  expect(refused).toHaveBeenCalledOnce();
  stop();
  await time.adjust(120_000);
  expect(FakeSocket.all).toHaveLength(1);
  start(handlers);
  const fresh = FakeSocket.all.at(-1)!;
  fresh.open();
  expect(fresh.sent).toEqual([watching(null)]);
});

it("ignores delayed resume and presence callbacks after replacing a login", async () => {
  const { start, stop } = connection;
  const handlers = { onConnected() {}, onEvent() {}, onStateChange() {}, onRefused() {} };
  start(handlers);
  const resumed = resumeListener!;
  const active = presenceListener!;
  stop();
  start(handlers);
  const fresh = FakeSocket.all.at(-1)!;
  fresh.open();
  active(true);
  resumed();
  expect(fresh.sent).toEqual([watching(null)]);
  expect(fresh.readyState).toBe(FakeSocket.OPEN);
  expect(FakeSocket.all).toHaveLength(2);
});

it("replaces a socket stuck before its opening handshake", async () => {
  const { start } = connection;
  start({ onConnected() {}, onEvent() {}, onStateChange() {}, onRefused() {} });
  const first = FakeSocket.all.at(-1)!;
  await time.adjust(22_000);
  expect(first.readyState).toBe(3);
  expect(FakeSocket.all).toHaveLength(2);
});
