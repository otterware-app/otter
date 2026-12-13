import { describe, expect, it } from "vite-plus/test";
import { manualSync } from "./manual-sync";

describe("manual refresh", () => {
  it("coalesces requests until the shared status settles and accepts fast completions", async () => {
    let time = 0;
    const calls: string[] = [];
    const refresh = manualSync(
      ["one"],
      async (id) => calls.push(id),
      () => time,
    );
    refresh.status(true);
    await refresh.start();
    time += 1_000;
    await refresh.start();
    expect(calls).toHaveLength(1);
    refresh.status(false);
    await refresh.start();
    await refresh.start();
    expect(calls).toHaveLength(2);
    time += 1_000;
    await refresh.start();
    expect(calls).toHaveLength(3);
  });

  it("waits for the first status update even if the request has already returned", async () => {
    let time = 0;
    let calls = 0;
    const refresh = manualSync(
      ["one"],
      async () => calls++,
      () => time,
    );
    await refresh.start();
    time += 50;
    refresh.status(true);
    time += 1_000;
    await refresh.start();
    expect(calls).toBe(1);
    refresh.status(false);
    await refresh.start();
    expect(calls).toBe(2);
  });

  it("isolates rejected accounts, recovers from stale busy state and bounds dispatch", async () => {
    let time = 0;
    let active = 0;
    let maximum = 0;
    const accounts = Array.from({ length: 10 }, (_, i) => String(i));
    const called: string[] = [];
    const refresh = manualSync(
      accounts,
      async (id) => {
        called.push(id);
        active += 1;
        maximum = Math.max(maximum, active);
        await Promise.resolve();
        active -= 1;
        if (id === "0") throw new Error("signed out");
      },
      () => time,
    );
    await refresh.start();
    expect(called).toHaveLength(10);
    expect(maximum).toBeLessThanOrEqual(4);
    time += 800;
    refresh.status(true);
    await refresh.start();
    time += 61_000;
    await refresh.start();
    expect(called).toHaveLength(30);
  });

  it("stops starting queued accounts when its owner unmounts", async () => {
    const calls: string[] = [];
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const refresh = manualSync(["a", "b", "c", "d", "e"], async (id) => {
      calls.push(id);
      await pending;
    });
    const running = refresh.start();
    await Promise.resolve();
    refresh.dispose();
    await running;
    release();
    expect(calls).not.toContain("e");
  });
});
