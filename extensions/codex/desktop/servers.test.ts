import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { CODEX_DEFAULTS } from "./settings.ts";
import { utilityServer } from "./servers.ts";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("@otter/otter-desktop/extension-kit", () => ({ agentWorkspace: async () => "/workspace" }));
vi.mock("./codex-app-server.ts", () => ({ CodexAppServer: { start: spawn } }));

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
    const first = utility.use(CODEX_DEFAULTS, async () => slow);
    await utility.use(CODEX_DEFAULTS, async (s) => expect(s).toBe(server));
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
    await utility.use(CODEX_DEFAULTS, async () => {});
    first.alive = false;
    await utility.use(CODEX_DEFAULTS, async (s) => expect(s).toBe(next));
    utility.stop();
    await vi.advanceTimersByTimeAsync(1);
    expect(next.kill).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    await expect(utility.use(CODEX_DEFAULTS, async () => {})).rejects.toThrow("stopped");
  });

  it("retries after a failed launch", async () => {
    const server = fakeServer();
    spawn.mockRejectedValueOnce(new Error("not installed")).mockResolvedValueOnce(server);
    const utility = utilityServer();
    await expect(utility.use(CODEX_DEFAULTS, async () => {})).rejects.toThrow("not installed");
    await utility.use(CODEX_DEFAULTS, async (s) => expect(s).toBe(server));
    utility.stop();
  });
});
