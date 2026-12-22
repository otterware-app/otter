import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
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
  const scope = Scope.makeUnsafe();
  const started = Effect.runPromise(
    CodexAppServer.start(CODEX_DEFAULTS, "/workspace").pipe(
      Scope.provide(scope),
      Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
    ),
  );
  const close = () => Effect.runPromise(Scope.close(scope, Exit.void));
  return { child, started, calls, reply, close };
}

beforeEach(() => {
  vi.useFakeTimers();
  spawn.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

it("rejects a failed spawn without initializing", async () => {
  const process = new EventEmitter();
  spawn.mockImplementation(() => {
    queueMicrotask(() => process.emit("error", new Error("unavailable")));
    return Object.assign(process, { kill: vi.fn() });
  });
  await expect(
    Effect.runPromise(Effect.scoped(CodexAppServer.start(CODEX_DEFAULTS, "/workspace"))),
  ).rejects.toBeInstanceOf(CodexSpawnError);
});

it("stops a process whose handshake never finishes", async () => {
  const { started, child } = launch();
  const result = expect(started).rejects.toThrow("initialize");
  await vi.advanceTimersByTimeAsync(30_001);
  await result;
  expect(child.kill).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("cleans up a timed out reply without stealing the next one", async () => {
  const { started, calls, child, reply, close } = launch();
  await vi.advanceTimersByTimeAsync(0);
  reply({ id: calls[0].id, result: { userAgent: "codex/2.0" } });
  await vi.advanceTimersByTimeAsync(1);
  const server = await started;
  expect(server.version).toBe("2.0");
  const expired = expect(Effect.runPromise(server.request("read", {}, 100))).rejects.toThrow(
    "Timed out",
  );
  await vi.advanceTimersByTimeAsync(101);
  await expired;
  const next = Effect.runPromise(server.request("next", {}, 500));
  reply({ id: calls.at(-2)!.id, result: "late" });
  await vi.advanceTimersByTimeAsync(1);
  reply({ id: calls.at(-1)!.id, result: "new" });
  await vi.advanceTimersByTimeAsync(1);
  expect(await next).toBe("new");
  await close();
  expect(child.kill).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("ends every pending request once when the app-server pipe breaks", async () => {
  const { started, child, reply, close } = launch();
  await vi.advanceTimersByTimeAsync(0);
  reply({ id: 1, result: {} });
  await vi.advanceTimersByTimeAsync(1);
  const server = await started;
  server.onExit = vi.fn();
  const pending = Promise.allSettled([
    Effect.runPromise(server.request("one", {}, 500)),
    Effect.runPromise(server.request("two")),
  ]);
  child.stdin.emit("error", new Error("pipe closed"));
  child.emit("exit", 1);
  expect((await pending).map((r) => r.status)).toEqual(["rejected", "rejected"]);
  expect(server.onExit).toHaveBeenCalledOnce();
  expect(server.alive).toBe(false);
  await close();
  expect(vi.getTimerCount()).toBe(0);
});

it("delivers the last split reply before reporting process exit", async () => {
  const { started, child, reply, close } = launch();
  await vi.advanceTimersByTimeAsync(0);
  reply({ id: 1, result: {} });
  await vi.advanceTimersByTimeAsync(1);
  const server = await started;
  const answer = expect(Effect.runPromise(server.request("read"))).resolves.toBe("café");
  const frame = Buffer.from(JSON.stringify({ id: 2, result: "café" }) + "\n");
  child.stdout.write(frame.subarray(0, -4));
  child.stdout.end(frame.subarray(-4));
  child.emit("exit", 0);
  await vi.advanceTimersByTimeAsync(1);
  await answer;
  expect(server.alive).toBe(false);
  await close();
});
