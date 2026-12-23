import { it } from "@effect/vitest";
import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import { afterEach, beforeEach, describe, expect, vi } from "vite-plus/test";

const fixture = vi.hoisted(() => ({
  app: null as unknown as import("node:events").EventEmitter,
  children: [] as Array<
    import("node:events").EventEmitter & { postMessage: (message: unknown) => void }
  >,
  error: vi.fn(),
  warn: vi.fn(),
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => true),
    encryptString: vi.fn((text: string) => Buffer.from(`sealed:${text}`)),
  },
}));

vi.mock("@otter/extension-browser/main", () => ({ runAgentBrowser: vi.fn() }));

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  fixture.app = Object.assign(new EventEmitter(), {
    whenReady: () => Promise.resolve(),
    getPath: () => "/tmp",
    getVersion: () => "0.0.0",
    isPackaged: false,
  });
  return {
    app: fixture.app,
    clipboard: {},
    dialog: {},
    ipcMain: { on: vi.fn() },
    nativeImage: {},
    Notification: {},
    powerMonitor: { on: vi.fn(), getSystemIdleTime: () => 0 },
    safeStorage: fixture.safeStorage,
    shell: {},
    utilityProcess: {
      fork: () => {
        const child = Object.assign(new EventEmitter(), { postMessage: vi.fn() });
        fixture.children.push(child);
        return child;
      },
    },
  };
});
vi.mock("./error-reports.ts", () => ({
  reportedByBackend: vi.fn(),
  followErrorReportsConfig: vi.fn(),
  sendsErrorReports: false,
}));
vi.mock("./ipc.ts", () => ({ broadcast: vi.fn() }));
vi.mock("./logger.ts", () => ({
  logger: { error: fixture.error, warn: fixture.warn },
  writeLog: vi.fn(),
}));
vi.mock("./os/index.ts", () => ({ hostOS: {} }));
vi.mock("./resources.ts", () => ({ agentIconImage: vi.fn() }));
vi.mock("./services/open-message-target.ts", () => ({ setPendingOpenMessage: vi.fn() }));
vi.mock("./windows/main-window.ts", () => ({ focusMainWindow: vi.fn() }));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  fixture.children.length = 0;
  fixture.safeStorage.isEncryptionAvailable.mockReturnValue(true);
});

afterEach(() => {
  fixture.app.emit("before-quit");
  fixture.app.removeAllListeners();
});

const start = Effect.gen(function* () {
  const host = yield* Effect.promise(() => import("./backend-host.ts"));
  const started = yield* Effect.forkChild(host.startBackend, { startImmediately: true });
  return { child: fixture.children[0]!, started, host };
});

describe("the mail backend's exit", () => {
  it.effect("forwards renderer calls once and keeps process-only operations in main", () =>
    Effect.gen(function* () {
      const { child, host } = yield* start;
      const { ipcMain } = yield* Effect.promise(() => import("electron"));
      child.emit("message", { type: "ready" });
      const registered = vi.mocked(ipcMain.on).mock.calls.filter(([name]) => name === "otter:rpc");
      expect(registered).toHaveLength(1);
      const reply = vi.fn();
      const dispatch = registered[0]![1];
      for (const tag of ["desktop:syncAll", "desktop:attachmentBytes"]) {
        dispatch({ reply } as never, {
          _tag: "Request",
          tag,
          id: 1,
          payload: undefined,
          headers: [],
        });
        expect(reply).toHaveBeenLastCalledWith(
          "otter:rpc",
          expect.objectContaining({ exit: expect.objectContaining({ _tag: "Failure" }) }),
        );
      }
      const { invokeBackend } = host;
      const call = invokeBackend("desktop:syncAll");
      yield* TestClock.adjust(0);
      expect(child.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "rpc",
          message: expect.objectContaining({ tag: "desktop:syncAll" }),
        }),
      );
      child.emit("message", {
        type: "rpc",
        response: { _tag: "Exit", requestId: 1, exit: { _tag: "Success", value: { ok: true } } },
      });
      expect(yield* Effect.promise(() => call)).toEqual({ ok: true });
    }),
  );

  it.effect("retires the old renderer's streams without cancelling accepted writes on reload", () =>
    Effect.gen(function* () {
      const { child } = yield* start;
      const { ipcMain } = yield* Effect.promise(() => import("electron"));
      const { EventEmitter } = yield* Effect.promise(() => import("node:events"));
      child.emit("message", { type: "ready" });
      const dispatch = vi
        .mocked(ipcMain.on)
        .mock.calls.findLast(([name]) => name === "otter:rpc")![1];
      const sender = Object.assign(new EventEmitter(), { isDestroyed: () => false });
      const reply = vi.fn();
      const request = (id: number, tag: string) =>
        dispatch({ sender, reply } as never, {
          _tag: "Request",
          id,
          tag,
          headers: [],
          payload: {},
        });
      request(1, "agent:sessionMessages");
      request(2, "gmail:sendMessage");
      yield* TestClock.adjust(0);
      sender.emit("did-navigate");
      expect(child.postMessage).toHaveBeenCalledWith({
        type: "rpc",
        message: { _tag: "Interrupt", requestId: 1 },
      });
      expect(child.postMessage).not.toHaveBeenCalledWith({
        type: "rpc",
        message: { _tag: "Interrupt", requestId: 2 },
      });
      request(1, "gmail:listAccounts");
      yield* TestClock.adjust(0);
      for (const requestId of [1, 2, 3]) {
        child.emit("message", {
          type: "rpc",
          response: { _tag: "Exit", requestId, exit: { _tag: "Success", value: requestId } },
        });
      }
      expect(reply).toHaveBeenCalledExactlyOnceWith("otter:rpc", {
        _tag: "Exit",
        requestId: 1,
        exit: { _tag: "Success", value: 3 },
      });
    }),
  );

  it.effect("reports and restarts a backend that dies while the app runs", () =>
    Effect.gen(function* () {
      const { child } = yield* start;
      child.emit("exit", 9);
      expect(fixture.error).toHaveBeenCalledOnce();
      yield* TestClock.adjust(999);
      expect(fixture.children).toHaveLength(1);
      yield* TestClock.adjust(1);
      expect(fixture.children).toHaveLength(2);
    }),
  );

  it.effect("doubles the delay after each failed start up to 30 seconds", () =>
    Effect.gen(function* () {
      yield* start;
      for (const delay of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]) {
        const count = fixture.children.length;
        fixture.children.at(-1)!.emit("exit", 1);
        yield* TestClock.adjust(delay - 1);
        expect(fixture.children).toHaveLength(count);
        yield* TestClock.adjust(1);
        expect(fixture.children).toHaveLength(count + 1);
      }
    }),
  );

  it.effect("cancels a scheduled restart when starting the backend directly", () =>
    Effect.gen(function* () {
      const { child, host, started } = yield* start;
      const clock = yield* TestClock.testClockWith(Effect.succeed);
      child.emit("exit", 1);
      yield* TestClock.adjust(100);
      expect(clock.stateUnsafe().sleeps).toHaveLength(1);
      const next = yield* Effect.forkChild(host.startBackend);
      yield* TestClock.adjust(0);
      expect(clock.stateUnsafe().sleeps).toHaveLength(0);
      expect(fixture.children).toHaveLength(2);
      fixture.children[1]!.emit("message", { type: "ready" });
      yield* Fiber.joinAll([started, next]);
    }),
  );

  it.effect("restarts without reporting a backend terminated from outside the app", () =>
    Effect.gen(function* () {
      const { child } = yield* start;
      child.emit("exit", 15);
      expect(fixture.error).not.toHaveBeenCalled();
      expect(fixture.warn).toHaveBeenCalledWith(
        "backend",
        expect.stringContaining("terminated (15)"),
      );
      yield* TestClock.adjust(1_000);
      expect(fixture.children).toHaveLength(2);
    }),
  );

  it.effect(
    "keeps callers waiting through a failed startup and rejects accepted writes only once",
    () =>
      Effect.gen(function* () {
        const { child: first, host, started } = yield* start;
        const { invokeBackend } = host;
        const reading = invokeBackend("desktop:syncAll");
        first.emit("exit", 1);
        yield* TestClock.adjust(1_000);
        const second = fixture.children[1]!;
        second.emit("message", { type: "ready", channels: [] });
        yield* Fiber.join(started);
        yield* TestClock.adjust(0);
        expect(second.postMessage).toHaveBeenCalledWith(
          expect.objectContaining({ type: "rpc", message: expect.objectContaining({ id: 1 }) }),
        );
        second.emit("message", {
          type: "rpc",
          response: { _tag: "Exit", requestId: 1, exit: { _tag: "Success", value: { ok: true } } },
        });
        expect(yield* Effect.promise(() => reading)).toEqual({ ok: true });
        const write = invokeBackend("gmail:sendMessage", {
          accountId: "demo@otter.example",
          to: "other@otter.example",
          subject: "Delivery",
          body: "Test",
        });
        yield* TestClock.adjust(0);
        second.emit("exit", 9);
        expect((yield* Effect.flip(attempt(() => write))).message).toContain("stopped");
        const retry = invokeBackend("gmail:listAccounts");
        yield* TestClock.adjust(1_000);
        const replacement = fixture.children[2]!;
        replacement.emit("message", { type: "ready", channels: [] });
        yield* TestClock.adjust(0);
        expect(replacement.postMessage).not.toHaveBeenCalledWith(
          expect.objectContaining({
            message: expect.objectContaining({ tag: "gmail:sendMessage" }),
          }),
        );
        expect(replacement.postMessage).toHaveBeenCalledWith(
          expect.objectContaining({ type: "rpc", message: expect.objectContaining({ id: 3 }) }),
        );
        replacement.emit("message", {
          type: "rpc",
          response: { _tag: "Exit", requestId: 3, exit: { _tag: "Success", value: [] } },
        });
        expect(yield* Effect.promise(() => retry)).toEqual([]);
      }),
  );

  it.effect("settles queued calls and cancels restarts on quit", () =>
    Effect.gen(function* () {
      const { child, host } = yield* start;
      const { invokeBackend, stopBackend } = host;
      child.emit("exit", 1);
      const queued = invokeBackend("settings:get");
      stopBackend();
      expect((yield* Effect.flip(attempt(() => queued))).message).toContain("stopped");
      yield* TestClock.adjust(30_000);
      expect(fixture.children).toHaveLength(1);
    }),
  );

  it.effect("lets the backend go once the app is quitting, before will-quit", () =>
    Effect.gen(function* () {
      const { child } = yield* start;
      fixture.app.emit("before-quit");
      child.emit("exit", 15);
      expect(fixture.error).not.toHaveBeenCalled();
      yield* TestClock.adjust(60_000);
      expect(fixture.children).toHaveLength(1);
    }),
  );
});

describe("sealing a secret for the backend", () => {
  const seal = Effect.gen(function* () {
    const { child } = yield* start;
    child.emit("message", { type: "request", id: 7, kind: "seal", params: { text: "token" } });
    yield* TestClock.adjust(0);
    expect(child.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "reply" }));
    return vi.mocked(child.postMessage).mock.calls.at(-1)?.[0];
  });

  it.effect("encrypts with the keychain's key", () =>
    Effect.gen(function* () {
      expect(yield* seal).toEqual({
        type: "reply",
        id: 7,
        result: Buffer.from("sealed:token").toString("base64"),
      });
    }),
  );

  it.effect("refuses, saying why, without encrypting when the keychain is unavailable", () =>
    Effect.gen(function* () {
      const { SECRETS_UNAVAILABLE } = yield* Effect.promise(() => import("./backend-protocol.ts"));
      fixture.safeStorage.isEncryptionAvailable.mockReturnValue(false);
      expect(yield* seal).toEqual({ type: "reply", id: 7, error: SECRETS_UNAVAILABLE });
      expect(fixture.safeStorage.encryptString).not.toHaveBeenCalled();
    }),
  );

  it.effect("refuses a locked keychain before treating stored grants as unreadable", () =>
    Effect.gen(function* () {
      const { SECRETS_UNAVAILABLE } = yield* Effect.promise(() => import("./backend-protocol.ts"));
      fixture.safeStorage.isEncryptionAvailable.mockReturnValue(false);
      const { child } = yield* start;
      child.emit("message", {
        type: "request",
        id: 8,
        kind: "unsealMany",
        params: { items: ["sealed"] },
      });
      yield* TestClock.adjust(0);
      expect(child.postMessage).toHaveBeenCalledWith({
        type: "reply",
        id: 8,
        error: SECRETS_UNAVAILABLE,
      });
    }),
  );

  it.effect("passes on any other encryption failure as it is", () =>
    Effect.gen(function* () {
      fixture.safeStorage.encryptString.mockImplementationOnce(() => {
        throw new Error("Error while encrypting the text provided to safeStorage.encryptString.");
      });
      expect(yield* seal).toEqual({
        type: "reply",
        id: 7,
        error: "Error while encrypting the text provided to safeStorage.encryptString.",
      });
    }),
  );
});
