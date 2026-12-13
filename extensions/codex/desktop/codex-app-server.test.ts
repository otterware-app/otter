import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { CodexAppServer, CodexSpawnError } from "./codex-app-server.ts";
import { CODEX_DEFAULTS } from "./settings.ts";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("@otter/otter-desktop/extension-kit", () => ({
  ensureShellPath: async () => {},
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
  const started = CodexAppServer.start(CODEX_DEFAULTS, "/workspace");
  return { child, started, calls, reply };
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
  await expect(CodexAppServer.start(CODEX_DEFAULTS, "/workspace")).rejects.toBeInstanceOf(
    CodexSpawnError,
  );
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
  const { started, calls, child, reply } = launch();
  await vi.advanceTimersByTimeAsync(0);
  reply({ id: calls[0].id, result: { userAgent: "codex/2.0" } });
  const server = await started;
  expect(server.version).toBe("2.0");
  const expired = expect(server.request("read", {}, 100)).rejects.toThrow("Timed out");
  await vi.advanceTimersByTimeAsync(101);
  await expired;
  const next = server.request("next", {}, 500);
  reply({ id: calls.at(-2)!.id, result: "late" });
  reply({ id: calls.at(-1)!.id, result: "new" });
  expect(await next).toBe("new");
  server.kill();
  expect(child.kill).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("ends every pending request once when the app-server pipe breaks", async () => {
  const { started, child, reply } = launch();
  await vi.advanceTimersByTimeAsync(0);
  reply({ id: 1, result: {} });
  const server = await started;
  server.onExit = vi.fn();
  const pending = Promise.allSettled([server.request("one", {}, 500), server.request("two")]);
  child.stdin.emit("error", new Error("pipe closed"));
  child.emit("exit", 1);
  expect((await pending).map((r) => r.status)).toEqual(["rejected", "rejected"]);
  expect(server.onExit).toHaveBeenCalledOnce();
  expect(server.alive).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});
