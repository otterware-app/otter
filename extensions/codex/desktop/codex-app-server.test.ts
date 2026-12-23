import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";
import * as Scope from "effect/Scope";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { beforeEach, expect, vi } from "vite-plus/test";
import { CodexAppServer, CodexSpawnError } from "./codex-app-server.ts";
import { CODEX_DEFAULTS } from "./settings.ts";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("@otter/otter-desktop/extension-kit", () => ({
  ensureShellPath: () => Effect.void,
  logger: { info: vi.fn() },
}));

function launch() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
  });
  const calls: { method: string; id: number }[] = [];
  child.stdin.on("data", (chunk) => calls.push(JSON.parse(chunk.toString())));
  spawn.mockImplementation(() => {
    queueMicrotask(() => child.emit("spawn"));
    return child;
  });
  const reply = (value: object) => child.stdout.write(JSON.stringify(value) + "\n");
  return { child, calls, reply };
}

const start = CodexAppServer.start(CODEX_DEFAULTS, "/workspace");
const sleeps = TestClock.testClockWith((clock) => Effect.sync(() => clock.stateUnsafe().sleeps));

const initialize = Effect.fnUntraced(function* (result = {}) {
  const app = launch();
  const scope = yield* Scope.fork(yield* Effect.scope);
  const started = yield* Effect.forkChild(Scope.provide(start, scope));
  yield* TestClock.adjust(0);
  app.reply({ id: app.calls[0].id, result });
  const server = yield* Fiber.join(started);
  return { ...app, server, close: Scope.close(scope, Exit.void) };
});

beforeEach(() => {
  spawn.mockReset();
});

it.effect("rejects a failed spawn without initializing", () =>
  Effect.gen(function* () {
    const process = new EventEmitter();
    spawn.mockImplementation(() => {
      queueMicrotask(() => process.emit("error", new Error("unavailable")));
      return Object.assign(process, { kill: vi.fn() });
    });
    expect(yield* Effect.flip(Effect.scoped(start))).toBeInstanceOf(CodexSpawnError);
  }),
);

it.effect("stops a process whose handshake never finishes", () =>
  Effect.gen(function* () {
    const { child } = launch();
    const result = yield* Effect.forkChild(Effect.flip(Effect.scoped(start)));
    yield* TestClock.adjust("30 seconds");
    expect((yield* Fiber.join(result)).message).toContain("initialize");
    expect(child.kill).toHaveBeenCalledOnce();
    expect(yield* sleeps).toHaveLength(0);
  }),
);

it.effect("cleans up a timed out reply without stealing the next one", () =>
  Effect.gen(function* () {
    const { server, calls, child, reply, close } = yield* initialize({ userAgent: "codex/2.0" });
    expect(server.version).toBe("2.0");
    const expired = yield* Effect.forkChild(Effect.flip(server.request("read", {}, 100)));
    yield* TestClock.adjust(101);
    expect((yield* Fiber.join(expired)).message).toContain("Timed out");
    const next = yield* Effect.forkChild(server.request("next", {}, 500), {
      startImmediately: true,
    });
    reply({ id: calls.at(-2)!.id, result: "late" });
    yield* TestClock.adjust(1);
    reply({ id: calls.at(-1)!.id, result: "new" });
    expect(yield* Fiber.join(next)).toBe("new");
    yield* close;
    expect(child.kill).toHaveBeenCalledOnce();
    expect(yield* sleeps).toHaveLength(0);
  }),
);

it.effect("ends every pending request once when the app-server pipe breaks", () =>
  Effect.gen(function* () {
    const { server, child, close } = yield* initialize();
    server.onExit = vi.fn();
    const one = yield* Effect.forkChild(server.request("one", {}, 500), { startImmediately: true });
    const two = yield* Effect.forkChild(server.request("two"), { startImmediately: true });
    child.stdin.emit("error", new Error("pipe closed"));
    child.emit("exit", 1);
    expect((yield* Fiber.awaitAll([one, two])).map(Exit.isFailure)).toEqual([true, true]);
    expect(server.onExit).toHaveBeenCalledOnce();
    expect(server.alive).toBe(false);
    yield* close;
    expect(yield* sleeps).toHaveLength(0);
  }),
);

it.effect("delivers the last split reply before reporting process exit", () =>
  Effect.gen(function* () {
    const { server, child, close } = yield* initialize();
    const answer = yield* Effect.forkChild(server.request("read"), { startImmediately: true });
    const frame = Buffer.from(JSON.stringify({ id: 2, result: "café" }) + "\n");
    child.stdout.write(frame.subarray(0, -4));
    child.stdout.end(frame.subarray(-4));
    child.emit("exit", 0);
    yield* TestClock.adjust(1);
    expect(yield* Fiber.join(answer)).toBe("café");
    expect(server.alive).toBe(false);
    yield* close;
  }),
);
