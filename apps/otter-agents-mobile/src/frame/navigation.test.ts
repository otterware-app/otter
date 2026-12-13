import { followTaps } from "@otter/extension-agents/client/notifications";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

type Route = { name: string; params?: object; state?: Nav };
type Nav = { key: string; index?: number; routes: Route[] };

/** The root navigation: dispatches wait to be committed (Expo Router's POP lands later), or are held (a guarded sheet). */
const nav = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const queued: { count: number; target: string }[] = [];
  const self = {
    root: null as unknown as Nav,
    held: new Set<string>(),
    isReady: () => true,
    getRootState: () => self.root,
    dispatch(action: { type: string; payload: { count: number }; target: string }) {
      queued.push({ count: action.payload.count, target: action.target });
    },
    addListener(_event: "state", listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Applies the queued POPs a guarded sheet doesn't hold, and says the state changed. */
    commit() {
      for (const pop of queued.splice(0)) {
        if (self.held.has(pop.target)) continue;
        const find = (state: Nav): Nav | undefined =>
          state.key === pop.target
            ? state
            : state.routes.map((r) => r.state && find(r.state)).find(Boolean);
        const state = find(self.root)!;
        state.routes = state.routes.slice(0, state.routes.length - pop.count);
        if (state.index !== undefined) state.index = state.routes.length - 1;
      }
      listeners.forEach((listener) => listener());
    },
    reset() {
      listeners.clear();
      queued.length = 0;
      self.held.clear();
    },
  };
  return self;
});

const router = vi.hoisted(() => ({ navigate: vi.fn(), replace: vi.fn() }));

vi.mock("expo-router", () => ({ router, useNavigationContainerRef: () => nav }));
vi.mock("react", () => ({ useEffect: (effect: () => void) => effect() }));
vi.mock("@otter/ui-native/haptics", () => ({ haptics: { tap: () => {} } }));
vi.mock("@otter/extension-agents/client/agent-providers", () => ({
  useAgentProviders: () => ({}),
}));
type ChatListener = (next: { owner: string }, previous: { owner: string }) => void;
const listeners = vi.hoisted(() => new Set<ChatListener>());
vi.mock("@otter/extension-agents/client/chat-store", () => ({
  newChat: () => "new",
  useChats: {
    subscribe(listener: ChatListener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  },
}));

const { cancelPendingOpen, openChat, presents, useFollowNavigation } =
  await import("./navigation.ts");

const chatsStack = (...routes: Route[]): Nav => ({
  key: "chats",
  routes: [{ name: "index" }, { name: "agents/[id]/index", params: { id: "A" } }, ...routes],
});
const tabs = (stack: Nav): Route => ({
  name: "(tabs)",
  state: { key: "tabs", index: 0, routes: [{ name: "chats", state: stack }] },
});

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  listeners.clear();
  nav.reset();
  router.navigate.mockClear();
  router.replace.mockClear();
  presents(["scheduled/new"]);
  useFollowNavigation();
});

describe("opening a chat from behind sheets", () => {
  it("opens the tapped chat once Settings over another chat has closed", async () => {
    nav.root = { key: "root", index: 1, routes: [tabs(chatsStack()), { name: "settings" }] };
    const taps = followTaps({ open: openChat, failed: vi.fn() });
    taps.tap("push-B", async () => ({ chat: { id: "B" } }));
    await flush();
    expect(router.replace).not.toHaveBeenCalled();

    taps.tap("push-B", async () => ({ chat: { id: "B" } }));
    nav.commit();
    await flush();
    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith({
      pathname: "/agents/[id]",
      params: { id: "B" },
    });
  });

  it("opens it once a dirty editor's changes are discarded", async () => {
    nav.root = { key: "root", routes: [tabs(chatsStack({ name: "scheduled/new" }))] };
    nav.held.add("chats");
    const opened = openChat("B");
    nav.commit();
    expect(router.replace).not.toHaveBeenCalled();

    nav.held.clear();
    nav.dispatch({ type: "POP", payload: { count: 1 }, target: "chats" });
    nav.commit();
    expect(await opened).toBe(true);
    expect(router.replace).toHaveBeenCalledWith({
      pathname: "/agents/[id]",
      params: { id: "B" },
    });
  });

  it("gives up when the editor is kept, so leaving it later goes nowhere", async () => {
    nav.root = { key: "root", routes: [tabs(chatsStack({ name: "scheduled/new" }))] };
    nav.held.add("chats");
    const open = vi.fn(openChat);
    const taps = followTaps({ open, failed: vi.fn() });
    taps.tap("push-B", async () => ({ chat: { id: "B" } }));
    await flush();
    nav.commit();
    cancelPendingOpen();
    expect(await open.mock.results[0].value).toBe(false);

    nav.held.clear();
    nav.dispatch({ type: "POP", payload: { count: 1 }, target: "chats" });
    nav.commit();
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.navigate).not.toHaveBeenCalled();

    // Not taken as opened: tapping it again tries again.
    taps.tap("push-B", async () => ({ chat: { id: "B" } }));
    await flush();
    expect(router.replace).toHaveBeenCalledWith({
      pathname: "/agents/[id]",
      params: { id: "B" },
    });
  });

  it("doesn't open a tap's chat behind a sheet once a newer tap comes", async () => {
    nav.root = { key: "root", index: 1, routes: [tabs(chatsStack()), { name: "settings" }] };
    nav.held.add("root");
    const taps = followTaps({ open: openChat, failed: vi.fn(), cancelOpen: cancelPendingOpen });
    taps.tap("push-A", async () => ({ chat: { id: "A2" } }));
    await flush();
    taps.tap("push-B", () => new Promise(() => {}));

    nav.held.clear();
    nav.dispatch({ type: "POP", payload: { count: 1 }, target: "root" });
    nav.commit();
    await flush();
    expect(router.replace).not.toHaveBeenCalled();
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it.each(["stopped", "changed account"])(
    "cancels a tap behind a sheet when %s",
    async (reason) => {
      nav.root = { key: "root", index: 1, routes: [tabs(chatsStack()), { name: "settings" }] };
      nav.held.add("root");
      const taps = followTaps({ open: openChat, failed: vi.fn(), cancelOpen: cancelPendingOpen });
      taps.tap("push-A", async () => ({ chat: { id: "A2" } }));
      await flush();
      if (reason === "stopped") taps.stop();
      else for (const listener of listeners) listener({ owner: "B" }, { owner: "A" });
      expect(listeners.size).toBe(0);

      nav.held.clear();
      nav.dispatch({ type: "POP", payload: { count: 1 }, target: "root" });
      nav.commit();
      await flush();
      expect(router.replace).not.toHaveBeenCalled();
      expect(router.navigate).not.toHaveBeenCalled();
    },
  );

  it("says so when opening behind a closed sheet throws, so tapping again tries again", async () => {
    nav.root = { key: "root", index: 1, routes: [tabs(chatsStack()), { name: "settings" }] };
    const failed = vi.fn();
    const taps = followTaps({ open: openChat, failed, cancelOpen: cancelPendingOpen });
    router.replace.mockImplementationOnce(() => {
      throw new Error("no navigator");
    });
    taps.tap("push-B", async () => ({ chat: { id: "B" } }));
    await flush();
    nav.commit();
    await flush();
    expect(failed).toHaveBeenCalledWith(
      { failure: "failed", error: new Error("no navigator") },
      expect.any(Function),
    );

    nav.root.routes.push({ name: "settings" });
    nav.root.index = 1;
    taps.tap("push-B", async () => ({ chat: { id: "B" } }));
    await flush();
    nav.commit();
    await flush();
    expect(router.replace).toHaveBeenCalledTimes(2);
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("opens at once with nothing in front", () => {
    nav.root = { key: "root", routes: [tabs(chatsStack())] };
    expect(openChat("B")).toBe(true);
    expect(router.replace).toHaveBeenCalledTimes(1);
  });

  it("gives up when another sheet opens first", async () => {
    nav.root = { key: "root", index: 1, routes: [tabs(chatsStack()), { name: "settings" }] };
    nav.held.add("root");
    const opened = openChat("B");
    nav.root.routes[0].state!.routes[0].state!.routes.push({ name: "scheduled/new" });
    nav.commit();
    expect(await opened).toBe(false);
    expect(router.replace).not.toHaveBeenCalled();
  });
});
