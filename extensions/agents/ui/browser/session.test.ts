import { testPort } from "@otter/client/testing";
import type { BrowserStreamHandlers, BrowserStreamView } from "../../client/agent-browser.ts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createWebBrowserSession, type WebBrowserSessionState } from "./session";

afterEach(() => {
  vi.useRealTimers();
  delete (globalThis as { desktopBridge?: unknown }).desktopBridge;
});

describe("web live browser session visibility lifecycle", () => {
  it("pauses stream, event polling, control heartbeat, and tab-switch probes when hidden, and resolves target on return", async () => {
    vi.useFakeTimers();

    let eventsCalls = 0;
    const inputCalls: unknown[] = [];
    const viewCalls: unknown[] = [];
    let viewResponses: Array<
      { targetId: string; url: string; page: string; profile?: string } | Error
    > = [
      // Initial connect -> tab-1
      { targetId: "tab-1", url: "wss://gw/screencast/1", page: "https://one.example" },
      // Tab-switch probe fails once so a retry timer is armed before tab hides
      new Error("transient blip"),
      // Returning to visible resolves the current target -> tab-2
      { targetId: "tab-2", url: "wss://gw/screencast/2", page: "https://two.example" },
    ];

    const invoke = vi.fn(async (channel: string, params: Record<string, unknown>) => {
      if (channel === "agent:browserView") {
        viewCalls.push(params);
        const next = viewResponses.shift();
        if (next instanceof Error) throw next;
        return next ?? null;
      }
      if (channel === "agent:browserInput") {
        inputCalls.push(params);
        return { ok: true };
      }
      if (channel === "agent:browserEvents") {
        eventsCalls += 1;
        // First poll per tab returns immediately; subsequent polls wait until resolved or stopped.
        if (params.since === undefined) {
          return { run: "r1", seq: 1, dialog: null, field: false, events: [] };
        }
        return new Promise(() => {});
      }
      return null;
    });
    (globalThis as { desktopBridge?: unknown }).desktopBridge = { rpc: testPort(invoke) };

    const states: WebBrowserSessionState[] = [];
    const openedViews: BrowserStreamView[] = [];
    const closeFns: ReturnType<typeof vi.fn>[] = [];
    let latestHandlers: BrowserStreamHandlers | undefined;
    const detachFns: ReturnType<typeof vi.fn>[] = [];

    const session = createWebBrowserSession({
      provider: "openclaw",
      sessionId: "s1",
      visible: true,
      browsing: false,
      activity: 1,
      size: () => ({ width: 1280, height: 800 }),
      onState: (s) => states.push(s),
      onEvent: () => {},
      onDialog: () => {},
      openStream: (view, handlers) => {
        openedViews.push(view);
        latestHandlers = handlers;
        const close = vi.fn();
        closeFns.push(close);
        return close;
      },
      attachControl: () => {
        const detach = vi.fn();
        detachFns.push(detach);
        return { send: vi.fn(), detach };
      },
    });

    await vi.advanceTimersByTimeAsync(0);
    latestHandlers!.onLive();
    expect(states.at(-1)).toMatchObject({
      status: "live",
      tab: { targetId: "tab-1" },
      controlling: false,
    });
    expect(eventsCalls).toBe(2); // initial since:undefined + first long-poll

    // User takes control -> take:true + heartbeat after 10s.
    session.setControlling(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)?.controlling).toBe(true);
    expect(inputCalls).toEqual([{ provider: "openclaw", targetId: "tab-1", take: true }]);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(inputCalls).toHaveLength(2);

    // Activity starts a tab-switch probe which fails transiently and arms a backoff retry.
    session.update({ visible: true, browsing: false, activity: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(viewCalls).toHaveLength(2);

    // Hiding the Otter tab closes the stream, releases control, cancels tab-switch retries,
    // and stops event polling & control heartbeats.
    session.update({ visible: false, browsing: false, activity: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(closeFns[0]).toHaveBeenCalledTimes(1);
    expect(detachFns[0]).toHaveBeenCalledTimes(1);
    expect(states.at(-1)).toMatchObject({ tab: null, controlling: false });
    expect(inputCalls.at(-1)).toEqual({ provider: "openclaw", targetId: "tab-1", take: false });

    const viewsAtHide = viewCalls.length;
    const inputsAtHide = inputCalls.length;
    const eventsAtHide = eventsCalls;

    // While hidden, advancing time and receiving new activity must not poll, heartbeat, or probe.
    session.update({ visible: false, browsing: false, activity: 3 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(viewCalls).toHaveLength(viewsAtHide);
    expect(inputCalls).toHaveLength(inputsAtHide);
    expect(eventsCalls).toBe(eventsAtHide);

    // Returning to visible resolves the current target cleanly (tab-2) without re-taking control.
    session.update({ visible: true, browsing: false, activity: 3 });
    await vi.advanceTimersByTimeAsync(0);
    expect(viewCalls).toHaveLength(viewsAtHide + 1);
    expect(openedViews.at(-1)?.targetId).toBe("tab-2");
    latestHandlers!.onLive();
    expect(states.at(-1)).toMatchObject({
      status: "live",
      page: "https://two.example",
      tab: { targetId: "tab-2" },
      controlling: false,
    });
    expect(eventsCalls).toBe(eventsAtHide + 2);
    expect(inputCalls).toHaveLength(inputsAtHide);

    session.dispose();
    expect(closeFns[1]).toHaveBeenCalledTimes(1);
  });

  it("serializes release before re-taking control when hidden during an in-flight take", async () => {
    vi.useFakeTimers();

    let resolveFirstTake!: () => void;
    let resolveRelease!: () => void;
    const timeline: string[] = [];

    const invoke = vi.fn(async (channel: string, params: Record<string, unknown>) => {
      if (channel === "agent:browserView") {
        return { targetId: "tab-1", url: "wss://gw/screencast/1", page: "https://one.example" };
      }
      if (channel === "agent:browserEvents") {
        if (params.since === undefined) {
          return { run: "r1", seq: 1, dialog: null, field: false, events: [] };
        }
        return new Promise(() => {});
      }
      if (channel === "agent:browserInput") {
        if (params.take === true && timeline.length === 0) {
          timeline.push("take1:start");
          await new Promise<void>((resolve) => {
            resolveFirstTake = resolve;
          });
          timeline.push("take1:end");
          return { ok: true };
        }
        if (params.take === false) {
          timeline.push("release:start");
          await new Promise<void>((resolve) => {
            resolveRelease = resolve;
          });
          timeline.push("release:end");
          return { ok: true };
        }
        if (params.take === true) {
          timeline.push("take2:start");
          return { ok: true };
        }
      }
      return null;
    });
    (globalThis as { desktopBridge?: unknown }).desktopBridge = { rpc: testPort(invoke) };

    const states: WebBrowserSessionState[] = [];
    let latestHandlers: BrowserStreamHandlers | undefined;
    const session = createWebBrowserSession({
      provider: "openclaw",
      sessionId: "s1",
      visible: true,
      browsing: false,
      activity: 1,
      size: () => ({ width: 1280, height: 800 }),
      onState: (s) => states.push(s),
      onEvent: () => {},
      onDialog: () => {},
      openStream: (_view, handlers) => {
        latestHandlers = handlers;
        return () => {};
      },
      attachControl: () => ({ send: vi.fn(), detach: vi.fn() }),
    });

    await vi.advanceTimersByTimeAsync(0);
    latestHandlers!.onLive();

    // 1. Start taking control; take:true #1 is in flight.
    session.setControlling(true);
    expect(timeline).toEqual(["take1:start"]);

    // 2. Hide tab while take:true #1 is still pending -> release() awaits #1 then sends take:false.
    session.update({ visible: false, browsing: false, activity: 1 });
    expect(states.at(-1)?.controlling).toBe(false);

    // 3. Return to visible, reconnect to tab-1, and immediately request control again.
    session.update({ visible: true, browsing: false, activity: 1 });
    await vi.advanceTimersByTimeAsync(0);
    latestHandlers!.onLive();
    session.setControlling(true);

    // Second take must NOT fire before take:false has started and completed.
    expect(timeline).toEqual(["take1:start"]);

    // 4. First take finishes -> release (take:false) starts; second take still waits.
    resolveFirstTake();
    await vi.advanceTimersByTimeAsync(0);
    expect(timeline).toEqual(["take1:start", "take1:end", "release:start"]);

    // 5. Release (take:false) completes -> only now does take:true #2 start.
    resolveRelease();
    await vi.advanceTimersByTimeAsync(0);
    expect(timeline).toEqual([
      "take1:start",
      "take1:end",
      "release:start",
      "release:end",
      "take2:start",
    ]);
    expect(states.at(-1)?.controlling).toBe(true);

    invoke.mockResolvedValue({});
    session.dispose();
    await vi.advanceTimersByTimeAsync(0);
  });

  it("cancels a queued re-take if hidden again before the prior release finishes", async () => {
    vi.useFakeTimers();

    let resolveFirstTake!: () => void;
    let resolveRelease!: () => void;
    const inputCalls: unknown[] = [];

    const invoke = vi.fn(async (channel: string, params: Record<string, unknown>) => {
      if (channel === "agent:browserView") {
        return { targetId: "tab-1", url: "wss://gw/screencast/1", page: "https://one.example" };
      }
      if (channel === "agent:browserEvents") {
        if (params.since === undefined) {
          return { run: "r1", seq: 1, dialog: null, field: false, events: [] };
        }
        return new Promise(() => {});
      }
      if (channel === "agent:browserInput") {
        inputCalls.push(params);
        if (params.take === true && inputCalls.length === 1) {
          await new Promise<void>((resolve) => {
            resolveFirstTake = resolve;
          });
          return { ok: true };
        }
        if (params.take === false) {
          await new Promise<void>((resolve) => {
            resolveRelease = resolve;
          });
          return { ok: true };
        }
      }
      return null;
    });
    (globalThis as { desktopBridge?: unknown }).desktopBridge = { rpc: testPort(invoke) };

    const states: WebBrowserSessionState[] = [];
    let latestHandlers: BrowserStreamHandlers | undefined;
    const session = createWebBrowserSession({
      provider: "openclaw",
      sessionId: "s1",
      visible: true,
      browsing: false,
      activity: 1,
      size: () => ({ width: 1280, height: 800 }),
      onState: (s) => states.push(s),
      onEvent: () => {},
      onDialog: () => {},
      openStream: (_view, handlers) => {
        latestHandlers = handlers;
        return () => {};
      },
      attachControl: () => ({ send: vi.fn(), detach: vi.fn() }),
    });

    await vi.advanceTimersByTimeAsync(0);
    latestHandlers!.onLive();

    session.setControlling(true);
    session.update({ visible: false, browsing: false, activity: 1 });
    session.update({ visible: true, browsing: false, activity: 1 });
    await vi.advanceTimersByTimeAsync(0);
    latestHandlers!.onLive();

    // Queue re-take, then hide again before the prior release finishes.
    session.setControlling(true);
    session.update({ visible: false, browsing: false, activity: 1 });

    resolveFirstTake();
    await vi.advanceTimersByTimeAsync(0);
    resolveRelease();
    await vi.advanceTimersByTimeAsync(0);

    expect(inputCalls).toEqual([
      { provider: "openclaw", targetId: "tab-1", take: true },
      { provider: "openclaw", targetId: "tab-1", take: false },
    ]);
    expect(states.at(-1)?.controlling).toBe(false);

    session.dispose();
  });

  it("serializes release across viewer unmount and remount for the same provider and target", async () => {
    vi.useFakeTimers();

    let resolveRelease!: () => void;
    let resolveRemountTake!: () => void;
    const timeline: string[] = [];

    const invoke = vi.fn(async (channel: string, params: Record<string, unknown>) => {
      if (channel === "agent:browserView") {
        return {
          targetId: "tab-remount",
          profile: "openclaw",
          url: "wss://gw/screencast/remount",
          page: "https://remount.example",
        };
      }
      if (channel === "agent:browserEvents") {
        if (params.since === undefined) {
          return { run: "r1", seq: 1, dialog: null, field: false, events: [] };
        }
        return new Promise(() => {});
      }
      if (channel === "agent:browserInput") {
        if (params.take === true && timeline.length === 0) {
          timeline.push("mount1:take");
          return { ok: true };
        }
        if (params.take === false) {
          timeline.push("mount1:release:start");
          await new Promise<void>((resolve) => {
            resolveRelease = resolve;
          });
          timeline.push("mount1:release:end");
          return { ok: true };
        }
        if (params.take === true) {
          timeline.push("mount2:take:start");
          await new Promise<void>((resolve) => {
            resolveRemountTake = resolve;
          });
          timeline.push("mount2:take:end");
          return { ok: true };
        }
      }
      return null;
    });
    (globalThis as { desktopBridge?: unknown }).desktopBridge = { rpc: testPort(invoke) };

    let handlers1: BrowserStreamHandlers | undefined;
    const session1 = createWebBrowserSession({
      provider: "openclaw",
      sessionId: "s1",
      visible: true,
      browsing: false,
      activity: 1,
      size: () => ({ width: 1280, height: 800 }),
      onState: () => {},
      onEvent: () => {},
      onDialog: () => {},
      openStream: (_view, handlers) => {
        handlers1 = handlers;
        return () => {};
      },
      attachControl: () => ({ send: vi.fn(), detach: vi.fn() }),
    });

    await vi.advanceTimersByTimeAsync(0);
    handlers1!.onLive();
    session1.setControlling(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(timeline).toEqual(["mount1:take"]);

    // Switching away from the browser tab unmounts session1 while take:false stays in flight.
    session1.dispose();
    await vi.advanceTimersByTimeAsync(0);
    expect(timeline).toEqual(["mount1:take", "mount1:release:start"]);

    // Switching back mounts a brand-new session2 and requests control before release completes.
    const states2: WebBrowserSessionState[] = [];
    let handlers2: BrowserStreamHandlers | undefined;
    const session2 = createWebBrowserSession({
      provider: "openclaw",
      sessionId: "s1",
      visible: true,
      browsing: false,
      activity: 1,
      size: () => ({ width: 1280, height: 800 }),
      onState: (s) => states2.push(s),
      onEvent: () => {},
      onDialog: () => {},
      openStream: (_view, handlers) => {
        handlers2 = handlers;
        return () => {};
      },
      attachControl: () => ({ send: vi.fn(), detach: vi.fn() }),
    });

    await vi.advanceTimersByTimeAsync(0);
    handlers2!.onLive();
    session2.setControlling(true);

    // session2 must NOT issue take:true until session1's take:false finishes.
    expect(timeline).toEqual(["mount1:take", "mount1:release:start"]);
    expect(states2.at(-1)).toMatchObject({ controlling: false, taking: true });

    resolveRelease();
    await vi.advanceTimersByTimeAsync(0);
    expect(timeline).toEqual([
      "mount1:take",
      "mount1:release:start",
      "mount1:release:end",
      "mount2:take:start",
    ]);
    // Control still stays unacknowledged until mount2's take:true resolves.
    expect(states2.at(-1)).toMatchObject({ controlling: false, taking: true });

    resolveRemountTake();
    await vi.advanceTimersByTimeAsync(0);
    expect(timeline).toEqual([
      "mount1:take",
      "mount1:release:start",
      "mount1:release:end",
      "mount2:take:start",
      "mount2:take:end",
    ]);
    expect(states2.at(-1)).toMatchObject({ controlling: true, taking: false });

    // Clean up pending release promise on dispose.
    invoke.mockResolvedValue({});
    session2.dispose();
    await vi.advanceTimersByTimeAsync(0);
  });

  it("keeps controlling and input readiness false until a queued take:true is acknowledged", async () => {
    vi.useFakeTimers();

    let resolveRelease!: () => void;
    let resolveSecondTake!: () => void;
    let takeCount = 0;

    const invoke = vi.fn(async (channel: string, params: Record<string, unknown>) => {
      if (channel === "agent:browserView") {
        return {
          targetId: "tab-ack",
          url: "wss://gw/screencast/ack",
          page: "https://ack.example",
        };
      }
      if (channel === "agent:browserEvents") {
        if (params.since === undefined) {
          return { run: "r1", seq: 1, dialog: null, field: false, events: [] };
        }
        return new Promise(() => {});
      }
      if (channel === "agent:browserInput") {
        if (params.take === true) {
          takeCount += 1;
          if (takeCount === 1) return { ok: true };
          await new Promise<void>((resolve) => {
            resolveSecondTake = resolve;
          });
          return { ok: true };
        }
        if (params.take === false) {
          await new Promise<void>((resolve) => {
            resolveRelease = resolve;
          });
          return { ok: true };
        }
      }
      return null;
    });
    (globalThis as { desktopBridge?: unknown }).desktopBridge = { rpc: testPort(invoke) };

    const states: WebBrowserSessionState[] = [];
    const sentEvents: unknown[] = [];
    const attachControl = vi.fn(() => ({
      send: (event: unknown) => sentEvents.push(event),
      detach: vi.fn(),
    }));
    let latestHandlers: BrowserStreamHandlers | undefined;
    const session = createWebBrowserSession({
      provider: "openclaw",
      sessionId: "s1",
      visible: true,
      browsing: false,
      activity: 1,
      size: () => ({ width: 1280, height: 800 }),
      onState: (s) => states.push(s),
      onEvent: () => {},
      onDialog: () => {},
      openStream: (_view, handlers) => {
        latestHandlers = handlers;
        return () => {};
      },
      attachControl,
    });

    await vi.advanceTimersByTimeAsync(0);
    latestHandlers!.onLive();

    // First take -> acknowledged.
    session.setControlling(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)).toMatchObject({ controlling: true, taking: false });
    expect(attachControl).toHaveBeenCalledTimes(1);

    // Release (pending) then immediately re-take while release is in flight.
    session.setControlling(false);
    expect(states.at(-1)).toMatchObject({ controlling: false, taking: false });

    session.setControlling(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)).toMatchObject({ controlling: false, taking: true });
    expect(attachControl).toHaveBeenCalledTimes(1);

    // Sending a dialog answer while waiting for release must not be dispatched.
    session.send({ type: "dialog", accept: true });
    expect(sentEvents).toEqual([]);

    // Release resolves -> take #2 starts, but has not been acknowledged yet.
    resolveRelease();
    await vi.advanceTimersByTimeAsync(0);
    expect(takeCount).toBe(2);
    expect(states.at(-1)).toMatchObject({ controlling: false, taking: true });
    expect(attachControl).toHaveBeenCalledTimes(1);
    session.send({ type: "dialog", accept: true });
    expect(sentEvents).toEqual([]);

    // Once take #2 resolves, control becomes active and input/dialog commands flow.
    resolveSecondTake();
    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)).toMatchObject({ controlling: true, taking: false });
    expect(attachControl).toHaveBeenCalledTimes(2);
    session.send({ type: "dialog", accept: true });
    expect(sentEvents).toEqual([{ type: "dialog", accept: true }]);

    invoke.mockResolvedValue({});
    session.dispose();
    await vi.advanceTimersByTimeAsync(0);
  });
});

describe("remote browser file chooser", () => {
  it("only sends selections and cancellations while the initiating control is still held", async () => {
    vi.useFakeTimers();
    const uploads: unknown[] = [];
    let tab = "one";
    const invoke = async (channel: string, params: unknown) => {
      if (channel === "agent:browserView")
        return { targetId: tab, url: "wss://gateway.example/stream" };
      if (channel === "agent:browserEvents") return new Promise(() => {});
      if (channel === "agent:browserUpload") uploads.push(params);
      return { ok: true };
    };
    (globalThis as { desktopBridge?: unknown }).desktopBridge = { rpc: testPort(invoke) };
    let handlers!: BrowserStreamHandlers;
    const session = createWebBrowserSession({
      provider: "openclaw",
      sessionId: "test",
      visible: true,
      browsing: false,
      activity: 1,
      size: () => ({ width: 1280, height: 800 }),
      onState: () => {},
      onEvent: () => {},
      onDialog: () => {},
      openStream: (_, next) => {
        handlers = next;
        return () => {};
      },
      attachControl: () => ({ send: () => {}, detach: () => {} }),
    });
    const take = async () => {
      await vi.advanceTimersByTimeAsync(0);
      handlers.onLive();
      session.setControlling(true);
      await vi.advanceTimersByTimeAsync(0);
    };
    try {
      const file = { name: "sample", size: 5, data: vi.fn(async () => "aGVsbG8=") };
      const pick = vi.fn(async () => [file]);
      await session.pickFiles(pick);
      expect(pick).not.toHaveBeenCalled();
      await take();
      const delayed = session.pickFiles(pick);
      session.update({ visible: false });
      tab = "two";
      session.update({ visible: true });
      await take();
      await delayed;
      expect(pick).toHaveBeenCalledOnce();
      expect(file.data).not.toHaveBeenCalled();
      expect(uploads).toEqual([]);

      const cancellation = session.pickFiles(async () => []);
      session.setControlling(false);
      session.setControlling(true);
      await vi.advanceTimersByTimeAsync(0);
      await cancellation;
      expect(uploads).toEqual([]);

      await session.pickFiles(pick);
      await session.pickFiles(async () => []);
      expect(uploads).toEqual([
        { provider: "openclaw", targetId: "two", files: [{ name: "sample", data: "aGVsbG8=" }] },
        { provider: "openclaw", targetId: "two", files: [] },
      ]);
    } finally {
      session.dispose();
      await vi.advanceTimersByTimeAsync(0);
    }
  });
});
