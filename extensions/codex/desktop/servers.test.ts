import * as Effect from "effect/Effect";
import { attempt } from "@otter/core/extension-kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { CODEX_DEFAULTS } from "./settings.ts";
import { utilityServer } from "./servers.ts";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("@otter/otter-desktop/extension-kit", () => ({
  agentWorkspace: Effect.succeed("/workspace"),
}));
vi.mock("./codex-app-server.ts", () => ({
  CodexAppServer: {
    start: () =>
      Effect.acquireRelease(
        attempt(() => spawn() as Promise<ReturnType<typeof fakeServer>>),
        (server) => Effect.sync(() => server.kill()),
      ),
  },
}));

function fakeServer() {
  const server = {
    alive: true,
    kill: vi.fn(() => {
      server.alive = false;
    }),
  };
  return server;
}

describe("the shared Codex utility process", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    spawn.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits until the last reader finishes before starting the idle timeout", async () => {
    const server = fakeServer();
    spawn.mockResolvedValue(server);
    let release!: () => void;
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    const utility = utilityServer();
    const first = Effect.runPromise(utility.use(CODEX_DEFAULTS, () => attempt(() => slow)));
    await Effect.runPromise(
      utility.use(CODEX_DEFAULTS, (s) => Effect.sync(() => expect(s).toBe(server))),
    );
    await vi.advanceTimersByTimeAsync(60_001);
    expect(spawn).toHaveBeenCalledOnce();
    expect(server.alive).toBe(true);
    release();
    await first;
    await vi.advanceTimersByTimeAsync(60_001);
    expect(server.kill).toHaveBeenCalledOnce();
    utility.stop();
  });

  it("replaces a dead process and closes the replacement at shutdown", async () => {
    const first = fakeServer();
    const next = fakeServer();
    spawn.mockResolvedValueOnce(first).mockResolvedValueOnce(next);
    const utility = utilityServer();
    await Effect.runPromise(utility.use(CODEX_DEFAULTS, () => Effect.void));
    first.alive = false;
    await Effect.runPromise(
      utility.use(CODEX_DEFAULTS, (s) => Effect.sync(() => expect(s).toBe(next))),
    );
    utility.stop();
    await vi.advanceTimersByTimeAsync(1);
    expect(next.kill).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    await expect(Effect.runPromise(utility.use(CODEX_DEFAULTS, () => Effect.void))).rejects.toThrow(
      "stopped",
    );
  });

  it("retries after a failed launch", async () => {
    const server = fakeServer();
    spawn.mockRejectedValueOnce(new Error("not installed")).mockResolvedValueOnce(server);
    const utility = utilityServer();
    await expect(Effect.runPromise(utility.use(CODEX_DEFAULTS, () => Effect.void))).rejects.toThrow(
      "not installed",
    );
    await Effect.runPromise(
      utility.use(CODEX_DEFAULTS, (s) => Effect.sync(() => expect(s).toBe(server))),
    );
    utility.stop();
  });
});
