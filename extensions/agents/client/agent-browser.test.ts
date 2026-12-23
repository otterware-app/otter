import { testPort } from "@otter/client/testing";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  awaitBrowserRelease,
  browserActivity,
  browserFit,
  browserReleaseKey,
  checkBrowserTabSwitch,
  chooseBrowserFiles,
  createBrowserViewController,
  followBrowser,
  hasLiveBrowser,
  hasLiveBrowserActivity,
  holdBrowser,
  isBrowserStep,
  keyInput,
  pendingBrowserRelease,
  screencastClosed,
  screencastFrame,
  screencastPage,
  tapInput,
  trackBrowserRelease,
  type BrowserStreamHandlers,
  type BrowserStreamView,
  type BrowserViewerState,
} from "./agent-browser.ts";
import { set } from "./chat-state.ts";

function frame(meta: object, jpeg: number[]): ArrayBuffer {
  const header = new TextEncoder().encode(JSON.stringify(meta));
  const bytes = new Uint8Array(4 + header.length + jpeg.length);
  new DataView(bytes.buffer).setUint32(0, header.length);
  bytes.set(header, 4);
  bytes.set(jpeg, 4 + header.length);
  return bytes.buffer;
}

describe("the screencast", () => {
  it("reads a frame's page size and its JPEG", () => {
    const parsed = screencastFrame(frame({ cssWidth: 1280, cssHeight: 800 }, [0xff, 0xd8]))!;
    expect(parsed.size).toEqual({ cssWidth: 1280, cssHeight: 800 });
    expect([...parsed.jpeg]).toEqual([0xff, 0xd8]);
    expect(screencastFrame(frame({}, [1]))?.size).toBeNull();
  });

  it("has no frame in one cut short", () => {
    expect(screencastFrame(new Uint8Array([0, 0, 1]).buffer)).toBeNull();
    expect(screencastFrame(new Uint8Array([0, 0, 0, 9, 0x7b, 0x7d]).buffer)).toBeNull();
    expect(screencastFrame(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0x7b]).buffer)).toBeNull();
  });

  it("hears the page from ready and meta messages only", () => {
    expect(screencastPage('{"type":"meta","url":"https://a.com"}')).toBe("https://a.com");
    expect(screencastPage('{"type":"other","url":"https://a.com"}')).toBeNull();
  });

  it("gives up on what the gateway refuses, and asks again sooner for a closed tab", () => {
    expect(screencastClosed(4003, 1)).toHaveProperty("failed");
    expect(screencastClosed(4005, 1)).toHaveProperty("failed");
    expect(screencastClosed(4004, 5)).toEqual({ retryMs: 300 });
    expect(screencastClosed(1006, 1)).toEqual({ retryMs: 2000 });
    expect(screencastClosed(1006, 10)).toEqual({ retryMs: 15000 });
  });

  it("counts the agent's browsing across recognized OpenClaw variants without false positives", () => {
    const step = (
      title: string,
      opts: { kind?: "tool" | "web" | "command" | "read"; source?: string; output?: string } = {},
    ) => ({
      kind: "step" as const,
      step: {
        kind: opts.kind ?? ("tool" as const),
        title,
        ...(opts.source ? { source: opts.source } : {}),
      },
      ...(opts.output !== undefined && { output: opts.output }),
    });
    expect(
      browserActivity([
        {
          id: "a",
          role: "assistant",
          text: "",
          items: [
            step("Browser", { output: "ok" }),
            step("OpenClaw browser"),
            step("Browser.open", { output: "ok" }),
            step("Browser: navigate"),
            step("Browser (snapshot)", { output: "ok" }),
            step("Mcp openclaw browser", { output: "ok" }),
            // Otter's own in-app browser tools and unrelated steps must not match.
            step("Browser open", { output: "ok" }),
            step("Browser click", { output: "ok" }),
            step("Browser tabs", { output: "ok" }),
            step("Open in browser", { source: "Otter", output: "ok" }),
            step("Browser", { source: "Otter", output: "ok" }),
            step("Browser", { source: "Playwright", output: "ok" }),
            step("Searched the web", { kind: "web", output: "ok" }),
            step("Browser", { kind: "web", output: "ok" }),
            step("Ran browser", { kind: "command", output: "ok" }),
            step("Install browser", { output: "ok" }),
            { kind: "text", text: "x" },
          ],
        },
      ]),
    ).toEqual({ steps: 6, done: 4 });

    expect(isBrowserStep({ kind: "tool", title: "browser" })).toBe(true);
    expect(isBrowserStep({ kind: "tool", title: "Browser tool" })).toBe(true);
    expect(isBrowserStep({ kind: "tool", title: "Mcp openclaw browser browser" })).toBe(true);
    expect(isBrowserStep({ kind: "tool", title: "Browser", source: "OpenClaw" })).toBe(true);
    expect(isBrowserStep({ kind: "tool", title: "Browser extension" })).toBe(false);
    expect(isBrowserStep({ kind: "tool", title: "Browser snapshot" })).toBe(false);
  });

  it("exposes live browser viewer whenever capability and session exist, and promotes pill on activity", () => {
    expect(hasLiveBrowser({ liveBrowser: true, sessionId: "s1" })).toBe(true);
    expect(hasLiveBrowser({ liveBrowser: true, sessionId: null })).toBe(false);
    expect(hasLiveBrowser({ liveBrowser: false, sessionId: "s1" })).toBe(false);
    expect(hasLiveBrowser({ liveBrowser: false, sessionId: null, demo: true })).toBe(true);

    expect(hasLiveBrowserActivity({ liveBrowser: true, sessionId: "s1", activity: 1 })).toBe(true);
    expect(hasLiveBrowserActivity({ liveBrowser: true, sessionId: "s1", activity: 0 })).toBe(false);
    expect(hasLiveBrowserActivity({ liveBrowser: true, sessionId: null, activity: 2 })).toBe(false);
    expect(hasLiveBrowserActivity({ liveBrowser: false, sessionId: "s1", activity: 2 })).toBe(
      false,
    );
    expect(
      hasLiveBrowserActivity({ liveBrowser: false, sessionId: null, activity: 0, demo: true }),
    ).toBe(true);
  });
});

describe("touching the live view", () => {
  it("fits a wide page against the top, and maps a touch to the page and back", () => {
    const wide = browserFit(
      { width: 400, height: 800 },
      { width: 800, height: 500 },
      { width: 1600, height: 1000 },
    )!;
    expect(wide.rect).toEqual({ x: 0, y: 0, width: 400, height: 250 });
    expect(wide.scale).toBe(0.25);
    expect(wide.page({ x: 200, y: 125 })).toEqual({ x: 800, y: 500 });
    expect(wide.page({ x: 200, y: 300 })).toBeNull();
    expect(wide.page({ x: 500, y: 300 }, true)).toEqual({ x: 1600, y: 1000 });
    expect(wide.view({ x: 800, y: 500 })).toEqual({ x: 200, y: 125 });
  });

  it("fits a tall page in the middle", () => {
    const tall = browserFit(
      { width: 400, height: 200 },
      { width: 100, height: 200 },
      { width: 50, height: 100 },
    )!;
    expect(tall.rect).toEqual({ x: 150, y: 0, width: 100, height: 200 });
    expect(tall.page({ x: 150, y: 0 })).toEqual({ x: 0, y: 0 });
    expect(tall.page({ x: 100, y: 10 })).toBeNull();
    expect(tall.page({ x: 200, y: 100 })).toEqual({ x: 25, y: 50 });
    expect(tall.view({ x: 25, y: 50 })).toEqual({ x: 200, y: 100 });
    expect(
      browserFit({ width: 0, height: 0 }, { width: 1, height: 1 }, { width: 1, height: 1 }),
    ).toBeNull();
  });

  it("sends a tap and a key as the gateway replays them", () => {
    const tap = tapInput({ x: 3, y: 4 }, 2);
    expect(tap.map((e) => e.action)).toEqual(["move", "down", "up"]);
    expect(tap[1]).toMatchObject({ button: "left", clickCount: 2, x: 3, y: 4 });
    expect(tap[2].buttons).toBe(0);

    const enter = keyInput("\n");
    expect(enter[0]).toMatchObject({ key: "Enter", keyCode: 13, text: "\r" });
    expect(enter[1]).not.toHaveProperty("text");
    expect(keyInput("a")[0]).toMatchObject({ code: "KeyA", keyCode: 65, text: "a" });
    expect(keyInput("\b")[0]).not.toHaveProperty("text");
    expect(keyInput("é")[0]).toMatchObject({ text: "é" });
  });
});

afterEach(() => {
  set({ owner: null });
  vi.useRealTimers();
  delete (globalThis as { desktopBridge?: unknown }).desktopBridge;
});

it("drops pending file bytes, view results and input when the account changes", async () => {
  vi.useFakeTimers();
  set({ owner: { id: "copy-a", userId: "a", legacy: false } });
  const invoke = vi.fn(async () => ({ targetId: "tab", url: "wss://example.test/stream" }));
  (globalThis as { desktopBridge?: unknown }).desktopBridge = { rpc: testPort(invoke) };
  const target = { targetId: "tab" };
  const hold = holdBrowser("agent", target, vi.fn());
  const pending = chooseBrowserFiles("agent", target, [
    { name: "private", size: 1, data: async () => "AA==" },
  ]);
  const openStream = vi.fn(() => () => {});
  const controller = createBrowserViewController({
    provider: "agent",
    sessionId: "session",
    active: true,
    browsing: false,
    size: () => ({ width: 320, height: 320 }),
    onState: vi.fn(),
    openStream,
  });
  set({ owner: { id: "copy-b", userId: "b", legacy: false } });
  await pending;
  await hold.send(1, [{ action: "down" }]);
  await vi.advanceTimersByTimeAsync(15_000);
  await hold.release();
  controller.dispose();
  expect(openStream).not.toHaveBeenCalled();
  expect(invoke.mock.calls).toEqual([
    ["agent:browserInput", { owner: "copy-a", provider: "agent", targetId: "tab", take: true }],
    [
      "agent:browserView",
      { owner: "copy-a", provider: "agent", sessionId: "session", width: 320, height: 320 },
    ],
  ]);
});

it("releases a tab after a pending take is acknowledged", async () => {
  let acknowledge!: () => void;
  const taking = new Promise<void>((resolve) => {
    acknowledge = resolve;
  });
  const invoke = vi.fn().mockReturnValueOnce(taking).mockResolvedValue(undefined);
  (globalThis as { desktopBridge?: unknown }).desktopBridge = { rpc: testPort(invoke) };
  const hold = holdBrowser("openclaw", { targetId: "t" }, vi.fn());
  const released = hold.release();

  await Promise.resolve();
  expect(invoke.mock.calls).toEqual([
    ["agent:browserInput", { provider: "openclaw", targetId: "t", take: true }],
  ]);
  acknowledge();
  await released;
  expect(invoke.mock.lastCall).toEqual([
    "agent:browserInput",
    { provider: "openclaw", targetId: "t", take: false },
  ]);
});

it("serializes delayed control releases across viewer remounts per (provider, profile, targetId) (S21)", async () => {
  let finishRelease!: () => void;
  const timeline: string[] = [];
  const invoke = vi.fn(async (_channel: string, params: Record<string, unknown>) => {
    if (params.take === true && timeline.length === 0) {
      timeline.push("mount1:take");
      return { ok: true };
    }
    if (params.take === false) {
      timeline.push("mount1:release:start");
      await new Promise<void>((resolve) => {
        finishRelease = resolve;
      });
      timeline.push("mount1:release:end");
      return { ok: true };
    }
    if (params.take === true) {
      timeline.push("mount2:take");
      return { ok: true };
    }
    return { ok: true };
  });
  (globalThis as { desktopBridge?: unknown }).desktopBridge = { rpc: testPort(invoke) };

  const target = { targetId: "tab-ios", profile: "openclaw" };
  const key = browserReleaseKey("openclaw", target);
  const otherKey = browserReleaseKey("openclaw", { targetId: "tab-other", profile: "openclaw" });

  // Mount 1 takes control and unmounts while take:false is still in flight.
  const hold1 = holdBrowser("openclaw", target, vi.fn());
  await hold1.ready;
  trackBrowserRelease(key, hold1.release());
  await Promise.resolve();
  expect(timeline).toEqual(["mount1:take", "mount1:release:start"]);
  expect(pendingBrowserRelease(key)).toBeDefined();

  // Different target is not blocked by tab-ios's pending release.
  await awaitBrowserRelease(otherKey);

  // Mount 2 reopens the same tab and waits on the shared release tracker before calling holdBrowser.
  const mount2Take = (async () => {
    await awaitBrowserRelease(key);
    const hold2 = holdBrowser("openclaw", target, vi.fn());
    await hold2.ready;
    return hold2;
  })();

  await Promise.resolve();
  await Promise.resolve();
  expect(timeline).toEqual(["mount1:take", "mount1:release:start"]);

  finishRelease();
  const hold2 = await mount2Take;
  expect(timeline).toEqual([
    "mount1:take",
    "mount1:release:start",
    "mount1:release:end",
    "mount2:take",
  ]);
  expect(pendingBrowserRelease(key)).toBeUndefined();

  invoke.mockResolvedValue({ ok: true });
  await hold2.release();
});

describe("following the agent's tab", () => {
  it("hears the tab as it is, then what happens on it", async () => {
    const answers = [
      { run: "r1", seq: 3, dialog: null, field: true, events: [] },
      {
        run: "r1",
        seq: 5,
        dialog: null,
        events: [
          { type: "pointer", phase: "click", x: 10, y: 20.5, seq: 4 },
          { type: "field", editable: false, seq: 5 },
          { type: "fileChooser", multiple: false, seq: 5 },
          { type: "later", seq: 5 },
        ],
      },
    ];
    const invoke = vi.fn(
      async (_channel: string, _params: { since?: number }) =>
        answers.shift() ?? new Promise(() => {}),
    );
    (globalThis as { desktopBridge?: unknown }).desktopBridge = { rpc: testPort(invoke) };
    const events: unknown[] = [];
    const stop = followBrowser(
      "openclaw",
      { targetId: "t" },
      {
        onEvent: (event) => events.push(event),
        onDialog: () => {},
      },
    );
    await vi.waitFor(() => expect(events).toHaveLength(4));
    stop();
    expect(events).toEqual([
      { type: "field", editable: true },
      { type: "pointer", x: 10, y: 20.5, click: true },
      { type: "field", editable: false },
      { type: "fileChooser", multiple: false },
    ]);
    expect(invoke.mock.calls.map(([, params]) => params.since)).toEqual([undefined, 3, 5]);
  });
});

describe("live browser viewer lifecycle", () => {
  it("retries transient tab-switch probe failures and notifies once the tab changes", async () => {
    vi.useFakeTimers();
    const invoke = vi
      .fn()
      .mockRejectedValueOnce(new Error("Can't reach the gateway."))
      .mockResolvedValueOnce({ targetId: "tab-2", url: "wss://gw/screencast/2" });
    (globalThis as { desktopBridge?: unknown }).desktopBridge = { rpc: testPort(invoke) };

    const onChanged = vi.fn();
    const cancel = checkBrowserTabSwitch("openclaw", "s1", "tab-1", onChanged);

    await vi.advanceTimersByTimeAsync(0);
    expect(onChanged).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(4000);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(onChanged).toHaveBeenCalledTimes(1);
    cancel();
  });

  it("retries pending tab-switch probes until the new tab lands without notifying prematurely", async () => {
    vi.useFakeTimers();
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({ url: null, page: "https://b.example", pending: true })
      .mockResolvedValueOnce({ url: null, page: "https://b.example", pending: true })
      .mockResolvedValueOnce({
        targetId: "tab-b",
        url: "wss://gw/screencast/b",
        page: "https://b.example",
      });
    (globalThis as { desktopBridge?: unknown }).desktopBridge = { rpc: testPort(invoke) };

    const onChanged = vi.fn();
    const cancel = checkBrowserTabSwitch("openclaw", "s1", "tab-a", onChanged);

    await vi.advanceTimersByTimeAsync(0);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(onChanged).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(onChanged).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2000);
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(onChanged).toHaveBeenCalledTimes(1);
    cancel();
  });

  it("cancels pending tab-switch retries cleanly", async () => {
    vi.useFakeTimers();
    const invoke = vi.fn().mockRejectedValue(new Error("Gateway restarting"));
    (globalThis as { desktopBridge?: unknown }).desktopBridge = { rpc: testPort(invoke) };

    const onChanged = vi.fn();
    const cancel = checkBrowserTabSwitch("openclaw", "s1", "tab-1", onChanged);
    await vi.advanceTimersByTimeAsync(0);
    cancel();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("recovers from transient browserView failures via exponential backoff", async () => {
    vi.useFakeTimers();
    const invoke = vi
      .fn()
      .mockRejectedValueOnce(new Error("Can't reach the gateway."))
      .mockResolvedValueOnce({
        targetId: "tab-1",
        url: "wss://gw/screencast/1",
        page: "https://example.com",
      });
    (globalThis as { desktopBridge?: unknown }).desktopBridge = { rpc: testPort(invoke) };

    const states: BrowserViewerState[] = [];
    let streamHandlers: BrowserStreamHandlers | undefined;
    const closeStream = vi.fn();
    const controller = createBrowserViewController({
      provider: "openclaw",
      sessionId: "s1",
      active: true,
      browsing: false,
      size: () => ({ width: 1280, height: 800 }),
      onState: (s) => states.push(s),
      openStream: (_view, handlers) => {
        streamHandlers = handlers;
        return closeStream;
      },
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)).toEqual({
      status: "failed",
      problem: "Can't reach the gateway.",
      page: undefined,
      tab: null,
    });

    await vi.advanceTimersByTimeAsync(4000);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(states.at(-1)).toEqual({
      status: "connecting",
      problem: "",
      page: "https://example.com",
      tab: { targetId: "tab-1", profile: undefined },
    });

    streamHandlers!.onLive();
    expect(states.at(-1)?.status).toBe("live");

    controller.dispose();
    expect(closeStream).toHaveBeenCalledTimes(1);
  });

  it("retries during the first browser step startup race instead of flashing closed", async () => {
    vi.useFakeTimers();
    const invoke = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({
      targetId: "tab-1",
      url: "wss://gw/screencast/1",
      page: "https://start.example",
    });
    (globalThis as { desktopBridge?: unknown }).desktopBridge = { rpc: testPort(invoke) };

    const states: BrowserViewerState[] = [];
    let streamHandlers: BrowserStreamHandlers | undefined;
    const controller = createBrowserViewController({
      provider: "openclaw",
      sessionId: "s1",
      active: true,
      browsing: true,
      size: () => ({ width: 1280, height: 800 }),
      onState: (s) => states.push(s),
      openStream: (_view, handlers) => {
        streamHandlers = handlers;
        return () => {};
      },
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)?.status).toBe("connecting");
    expect(states.some((s) => s.status === "closed")).toBe(false);

    await vi.advanceTimersByTimeAsync(1000);
    expect(invoke).toHaveBeenCalledTimes(2);
    streamHandlers!.onLive();
    expect(states.at(-1)).toMatchObject({
      status: "live",
      page: "https://start.example",
      tab: { targetId: "tab-1" },
    });
    controller.dispose();
  });

  it("settles to closed when a browser step finishes without opening a tab", async () => {
    vi.useFakeTimers();
    const invoke = vi.fn().mockResolvedValue(null);
    (globalThis as { desktopBridge?: unknown }).desktopBridge = { rpc: testPort(invoke) };

    const states: BrowserViewerState[] = [];
    const controller = createBrowserViewController({
      provider: "openclaw",
      sessionId: "s1",
      active: true,
      browsing: true,
      size: () => ({ width: 1280, height: 800 }),
      onState: (s) => states.push(s),
      openStream: () => () => {},
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)?.status).toBe("connecting");

    controller.setBrowsing(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)?.status).toBe("closed");

    await vi.advanceTimersByTimeAsync(30_000);
    expect(invoke).toHaveBeenCalledTimes(2);
    controller.dispose();
  });

  it("issues only one reconnect lookup when the first browser step completes", async () => {
    vi.useFakeTimers();
    const invoke = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({
      targetId: "tab-1",
      url: "wss://gw/screencast/1",
      page: "https://done.example",
    });
    (globalThis as { desktopBridge?: unknown }).desktopBridge = { rpc: testPort(invoke) };

    const states: BrowserViewerState[] = [];
    let streamHandlers: BrowserStreamHandlers | undefined;
    const controller = createBrowserViewController({
      provider: "openclaw",
      sessionId: "s1",
      active: true,
      browsing: true,
      activity: 1,
      size: () => ({ width: 2000, height: 2000 }),
      onState: (s) => states.push(s),
      openStream: (_view, handlers) => {
        streamHandlers = handlers;
        return () => {};
      },
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(states.at(-1)?.status).toBe("connecting");

    // Step completes: browsing turns false and activity increments together in one update.
    controller.update({ active: true, browsing: false, activity: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(invoke).toHaveBeenCalledTimes(2);
    streamHandlers!.onLive();
    expect(states.at(-1)).toEqual({
      status: "live",
      problem: "",
      page: "https://done.example",
      tab: { targetId: "tab-1", profile: undefined },
    });

    // No extra scheduled retry fires after connecting.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(invoke).toHaveBeenCalledTimes(2);
    controller.dispose();
  });

  it("shows an honest unsupported status without retrying, and reconnects on new activity", async () => {
    vi.useFakeTimers();
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({
        url: null,
        page: "https://desktop.example",
        unsupported: "This chat used a browser on a connected device.",
      })
      .mockResolvedValueOnce({
        targetId: "tab-host",
        url: "wss://gw/screencast/host",
        page: "https://host.example",
      });
    (globalThis as { desktopBridge?: unknown }).desktopBridge = { rpc: testPort(invoke) };

    const states: BrowserViewerState[] = [];
    let streamHandlers: BrowserStreamHandlers | undefined;
    const controller = createBrowserViewController({
      provider: "openclaw",
      sessionId: "s1",
      active: true,
      browsing: false,
      size: () => ({ width: 1280, height: 800 }),
      onState: (s) => states.push(s),
      openStream: (_view, handlers) => {
        streamHandlers = handlers;
        return () => {};
      },
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)).toEqual({
      status: "unsupported",
      problem: "This chat used a browser on a connected device.",
      page: "https://desktop.example",
      tab: null,
    });

    await vi.advanceTimersByTimeAsync(60_000);
    expect(invoke).toHaveBeenCalledTimes(1);

    controller.onActivity();
    await vi.advanceTimersByTimeAsync(0);
    expect(invoke).toHaveBeenCalledTimes(2);
    streamHandlers!.onLive();
    expect(states.at(-1)).toMatchObject({ status: "live", tab: { targetId: "tab-host" } });
    controller.dispose();
  });

  it("pauses on background, reconnects on foreground, and switches tabs after activity", async () => {
    vi.useFakeTimers();
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({
        targetId: "tab-1",
        url: "wss://gw/screencast/1",
        page: "https://one.example",
      })
      .mockResolvedValueOnce({
        targetId: "tab-1",
        url: "wss://gw/screencast/1b",
        page: "https://one.example",
      })
      .mockRejectedValueOnce(new Error("transient blip"))
      .mockResolvedValueOnce({
        targetId: "tab-2",
        url: "wss://gw/screencast/2",
        page: "https://two.example",
      })
      .mockResolvedValueOnce({
        targetId: "tab-2",
        url: "wss://gw/screencast/2b",
        page: "https://two.example",
      });
    (globalThis as { desktopBridge?: unknown }).desktopBridge = { rpc: testPort(invoke) };

    const states: BrowserViewerState[] = [];
    const openedViews: BrowserStreamView[] = [];
    const closeFns: ReturnType<typeof vi.fn>[] = [];
    let latestHandlers: BrowserStreamHandlers | undefined;
    const controller = createBrowserViewController({
      provider: "openclaw",
      sessionId: "s1",
      active: true,
      browsing: false,
      size: () => ({ width: 2000, height: 2000 }),
      onState: (s) => states.push(s),
      openStream: (view, handlers) => {
        openedViews.push(view);
        latestHandlers = handlers;
        const close = vi.fn();
        closeFns.push(close);
        return close;
      },
    });

    await vi.advanceTimersByTimeAsync(0);
    latestHandlers!.onLive();
    expect(states.at(-1)?.status).toBe("live");
    expect(openedViews.at(-1)?.targetId).toBe("tab-1");

    // Backgrounding tears down the stream and ignores activity while away.
    controller.setActive(false);
    expect(closeFns[0]).toHaveBeenCalledTimes(1);
    expect(states.at(-1)?.tab).toBeNull();
    controller.onActivity();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(invoke).toHaveBeenCalledTimes(1);

    // Returning to foreground reconnects cleanly.
    controller.setActive(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(invoke).toHaveBeenCalledTimes(2);
    latestHandlers!.onLive();
    expect(states.at(-1)?.status).toBe("live");

    // New activity triggers a tab-switch check; transient failure retries and switches to tab-2.
    controller.onActivity();
    await vi.advanceTimersByTimeAsync(0);
    expect(invoke).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(4000);
    expect(invoke).toHaveBeenCalledTimes(5);
    expect(closeFns[1]).toHaveBeenCalledTimes(1);
    expect(openedViews.at(-1)?.targetId).toBe("tab-2");
    latestHandlers!.onLive();
    expect(states.at(-1)).toMatchObject({
      status: "live",
      page: "https://two.example",
      tab: { targetId: "tab-2" },
    });

    controller.dispose();
    expect(closeFns[2]).toHaveBeenCalledTimes(1);
  });

  it("retries pending gateway browser views with backoff even when browsing is false", async () => {
    vi.useFakeTimers();
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({ url: null, page: "https://launching.example", pending: true })
      .mockResolvedValueOnce({ url: null, page: "https://launching.example", pending: true })
      .mockResolvedValueOnce({
        targetId: "tab-1",
        url: "wss://gw/screencast/1",
        page: "https://launching.example",
      });
    (globalThis as { desktopBridge?: unknown }).desktopBridge = { rpc: testPort(invoke) };

    const states: BrowserViewerState[] = [];
    let streamHandlers: BrowserStreamHandlers | undefined;
    const controller = createBrowserViewController({
      provider: "openclaw",
      sessionId: "s1",
      active: true,
      browsing: false,
      size: () => ({ width: 2000, height: 2000 }),
      onState: (s) => states.push(s),
      openStream: (_view, handlers) => {
        streamHandlers = handlers;
        return () => {};
      },
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(states.at(-1)).toEqual({
      status: "connecting",
      problem: "",
      page: "https://launching.example",
      tab: null,
    });
    expect(states.some((s) => s.status === "closed")).toBe(false);

    await vi.advanceTimersByTimeAsync(1000);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(states.at(-1)?.status).toBe("connecting");

    await vi.advanceTimersByTimeAsync(2000);
    expect(invoke).toHaveBeenCalledTimes(3);
    streamHandlers!.onLive();
    expect(states.at(-1)).toEqual({
      status: "live",
      problem: "",
      page: "https://launching.example",
      tab: { targetId: "tab-1", profile: undefined },
    });

    controller.dispose();
  });

  it("bounds pending retries when browsing is false and settles to closed", async () => {
    vi.useFakeTimers();
    const invoke = vi.fn().mockResolvedValue({ url: null, pending: true });
    (globalThis as { desktopBridge?: unknown }).desktopBridge = { rpc: testPort(invoke) };

    const states: BrowserViewerState[] = [];
    const controller = createBrowserViewController({
      provider: "openclaw",
      sessionId: "s1",
      active: true,
      browsing: false,
      maxPendingAttempts: 3,
      size: () => ({ width: 2000, height: 2000 }),
      onState: (s) => states.push(s),
      openStream: () => () => {},
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(states.at(-1)?.status).toBe("connecting");

    await vi.advanceTimersByTimeAsync(1000 + 2000 + 4000);
    expect(invoke).toHaveBeenCalledTimes(4);
    expect(states.at(-1)).toEqual({
      status: "closed",
      problem: "",
      page: undefined,
      tab: null,
    });

    await vi.advanceTimersByTimeAsync(60_000);
    expect(invoke).toHaveBeenCalledTimes(4);
    controller.dispose();
  });
});
