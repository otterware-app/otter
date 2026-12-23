import { testPort } from "@otter/client/testing";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  clearedSession,
  followTaps,
  localChat,
  localNotificationChat,
  localSession,
  noticeShows,
  pointerChat,
  pushPointer,
  pushShows,
  pushedChat,
  tapId,
} from "./notifications.ts";
import { useChats, type Conversation } from "./chat-store.ts";

describe("agents' notifications", () => {
  it("show what the setting says, as on the Mac", () => {
    expect(noticeShows("all", "finished")).toBe(true);
    expect(noticeShows("needs-you", "finished")).toBe(false);
    expect(noticeShows("needs-you", "approval")).toBe(true);
    expect(noticeShows("needs-you", "message")).toBe(true);
    expect(noticeShows("off", "question")).toBe(false);
  });

  it("read the chat a push points at, for this account only", () => {
    const push = (pointer: object, userId = "u") => ({
      version: 1,
      kind: "agent",
      userId,
      pointer,
    });
    const approval = {
      kind: "approval",
      agentId: "scout",
      sessionKey: "agent:scout:otter-mail:plan",
      approvalId: "ap-1",
    };
    expect(pushPointer(push(approval), "u")).toEqual({ ...approval, resolved: false });
    expect(pushPointer(push({ ...approval, resolved: true }), "u")?.resolved).toBe(true);
    expect(pushPointer(push(approval, "someone else"), "u")).toBeNull();
    expect(pushPointer(push({ kind: "unknown", agentId: "scout" }), "u")).toBeNull();
    expect(pushPointer(push({ kind: "message", agentId: "" }), "u")).toBeNull();
    expect(clearedSession({ kind: "agent-clear", userId: "u", sessionKey: "s" })).toBe("s");
    expect(clearedSession(push(approval))).toBeNull();
  });

  it("checks the local account copy and accepts alerts from before copy ids", () => {
    const owner = { id: "fresh", userId: "alice", legacy: false };
    const data = { chat: "planning", userId: "alice" };
    expect(localNotificationChat({ ...data, owner: "fresh" }, owner)).toBe("planning");
    expect(localNotificationChat(data, owner)).toBe("planning");
    expect(localNotificationChat({ ...data, owner: "discarded" }, owner)).toBeNull();
    expect(localNotificationChat({ ...data, userId: "bob" }, owner)).toBeNull();
    expect(localNotificationChat({ userId: "alice" }, owner)).toBeNull();
  });

  it("find the chat, and stay quiet about the one on screen", () => {
    const chat = { id: "c", sessionId: "agent:scout:otter-mail:plan" } as Conversation;
    const pointer = pushPointer(
      {
        kind: "agent",
        userId: "u",
        pointer: { kind: "question", agentId: "scout", sessionKey: chat.sessionId },
      },
      "u",
    )!;
    expect(pointerChat([chat], pointer)).toBe(chat);
    expect(pushShows(pointer, "all", chat)).toBe(false);
    expect(pushShows(pointer, "all", undefined)).toBe(true);
    expect(pushShows({ ...pointer, kind: "finished" }, "needs-you", undefined)).toBe(false);
  });
});

describe("a tapped push", () => {
  afterEach(() => {
    vi.useRealTimers();
    useChats.setState({ conversations: [], owner: null });
    delete (globalThis as { desktopBridge?: unknown }).desktopBridge;
  });

  const pointer = {
    kind: "message" as const,
    agentId: "scout",
    sessionKey: "agent:scout:otter:new",
    resolved: false,
  };

  const bridge = (invoke: (...args: unknown[]) => Promise<unknown>) => {
    const spy = vi.fn(invoke);
    (globalThis as { desktopBridge?: unknown }).desktopBridge = { rpc: testPort(spy) };
    return spy;
  };

  it("stops a pending tap and delivery before another account can supply the same chat", async () => {
    const invoke = bridge(async () => ({ ok: true }));
    useChats.setState({ owner: { id: "copy-a", userId: "a", legacy: false }, ready: false });
    const open = vi.fn();
    const failed = vi.fn();
    const taps = followTaps({ open, failed });
    taps.tap("n1", () => pushedChat(pointer));
    const local = localChat("shared");
    const remote = pushedChat(pointer);
    useChats.setState({
      owner: { id: "copy-b", userId: "b", legacy: false },
      conversations: [{ id: "shared", sessionId: pointer.sessionKey } as Conversation],
    });
    expect(await local).toEqual({ failure: "missing" });
    expect(await remote).toEqual({ failure: "missing" });
    expect(invoke).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
    taps.stop();
  });

  it("opens the chat the agent makes for a session that had none", async () => {
    const made = {
      id: "scout-agent-scout-otter-new",
      sessionId: pointer.sessionKey,
    } as Conversation;
    const invoke = bridge(async () => {
      useChats.setState({ conversations: [made] });
      return { ok: true };
    });
    expect(await pushedChat(pointer)).toEqual({ chat: made });
    expect(invoke).toHaveBeenCalledWith("agent:delivered", {
      sessionKey: pointer.sessionKey,
      kind: pointer.kind,
    });
  });

  it("waits for chat store ready and returns missing for a deleted local chat", async () => {
    useChats.setState({ ready: false, conversations: [] });
    const pending = localChat("deleted-chat");
    useChats.setState({ ready: true, conversations: [{ id: "other" } as Conversation] });
    expect(await pending).toEqual({ failure: "missing" });
  });

  it("opens a local notification's chat through the chat that replaced it", async () => {
    const original = { id: "original", provider: "scout", sessionId: "s1" } as Conversation;
    useChats.setState({
      ready: true,
      conversations: [original],
      replacedIds: { "scout-s1": "original" },
    });
    expect(await localChat("scout-s1")).toEqual({ chat: original });
  });

  it("finds a local notification's chat by its session after a restart forgot what replaced it", async () => {
    const original = { id: "original", provider: "scout", sessionId: "s1" } as Conversation;
    useChats.setState({ ready: true, conversations: [original], replacedIds: {} });
    const session = localSession({ chat: "scout-s1", agentId: "scout", sessionKey: "s1" });
    expect(session).toEqual({ agentId: "scout", sessionKey: "s1" });
    expect(await localChat("scout-s1", session)).toEqual({ chat: original });
    expect(await localChat("scout-s1", { agentId: "other", sessionKey: "s1" })).toEqual({
      failure: "missing",
    });
    expect(localSession({ chat: "scout-s1" })).toBeNull();
  });

  it("opens a chat's second push after another chat, though iOS gives both its collapse id", async () => {
    const open = vi.fn(() => true);
    const taps = followTaps({ open, failed: vi.fn() });
    const push = (at: number) => ({
      version: 1,
      kind: "agent",
      userId: "u",
      pointer: { kind: "message", agentId: "scout", sessionKey: "s-A", at },
    });
    const first = tapId("u:s-A", 1_000, push(990));
    taps.tap(first, async () => ({ chat: { id: "A" } }));
    await vi.waitFor(() => expect(open).toHaveBeenLastCalledWith("A"));
    taps.tap(tapId("u:s-B", 2_000, push(1_990)), async () => ({ chat: { id: "B" } }));
    await vi.waitFor(() => expect(open).toHaveBeenLastCalledWith("B"));
    const second = tapId("u:s-A", 3_000, push(2_990));
    expect(second).not.toBe(first);
    taps.tap(second, async () => ({ chat: { id: "A" } }));
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(3));
    expect(open).toHaveBeenLastCalledWith("A");

    // The same response heard twice (a tap that launched the app) still opens once.
    taps.tap(tapId("u:s-A", 3_000, push(2_990)), async () => ({ chat: { id: "A" } }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(open).toHaveBeenCalledTimes(3);
  });

  it("does not latch opened when open returns false (e.g. guarded sheet refused dismissal)", async () => {
    let blocked = true;
    const open = vi.fn(() => !blocked);
    const failed = vi.fn();
    const taps = followTaps({ open, failed });
    taps.tap("n-dirty", async () => ({ chat: { id: "c-target" } }));
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    blocked = false;
    taps.tap("n-dirty", async () => ({ chat: { id: "c-target" } }));
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    expect(failed).not.toHaveBeenCalled();
  });

  it("opens one already here without asking", async () => {
    const here = { id: "c", sessionId: pointer.sessionKey } as Conversation;
    const invoke = bridge(async () => ({ ok: true }));
    useChats.setState({ conversations: [here] });
    expect(await pushedChat(pointer)).toEqual({ chat: here });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("says it points at no session, without asking", async () => {
    const invoke = bridge(async () => ({ ok: true }));
    useChats.setState({ conversations: [{ id: "c", sessionId: "other" } as Conversation] });
    expect(await pushedChat({ ...pointer, sessionKey: null })).toEqual({ failure: "missing" });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("gives up on a chat that never comes after 15 seconds, and never opens another", async () => {
    bridge(async () => {
      useChats.setState({
        conversations: [{ id: "other", sessionId: "agent:scout:otter:other" } as Conversation],
      });
      return { ok: true };
    });
    vi.useFakeTimers();
    let result: unknown;
    void pushedChat(pointer).then((r) => (result = r));
    await vi.advanceTimersByTimeAsync(14_999);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toEqual({ failure: "timeout" });
  });

  it("says why when the agent can't be asked to catch up", async () => {
    const error = new Error("No gateway");
    bridge(async () => {
      throw error;
    });
    expect(await pushedChat(pointer)).toMatchObject({
      failure: "failed",
      error: { _tag: "OperationFailed", message: error.message },
    });

    delete (globalThis as { desktopBridge?: unknown }).desktopBridge;
    expect(await pushedChat(pointer)).toMatchObject({ failure: "failed" });
  });

  it("still opens the chat the account brings while the agent can't be asked", async () => {
    const synced = { id: "c", sessionId: pointer.sessionKey } as Conversation;
    bridge(async () => {
      useChats.setState({ conversations: [synced] });
      throw new Error("No gateway");
    });
    expect(await pushedChat(pointer)).toEqual({ chat: synced });
  });
});

describe("taps on notifications", () => {
  afterEach(() => {
    vi.useRealTimers();
    useChats.setState({ conversations: [], watched: null });
    delete (globalThis as { desktopBridge?: unknown }).desktopBridge;
  });

  const later = <T>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  };
  const follow = () => {
    const open = vi.fn<(id: string) => void>();
    const failed = vi.fn<(failure: unknown, retry: () => void) => void>();
    return { open, failed, taps: followTaps({ open, failed }) };
  };

  it("give up on an earlier tap's chat waiting to open when a newer tap comes, or they stop", async () => {
    const waits: { resolve: (opened: boolean) => void }[] = [];
    const open = vi.fn(() => new Promise<boolean>((resolve) => waits.push({ resolve })));
    const cancelOpen = vi.fn(() => waits.splice(0).forEach((w) => w.resolve(false)));
    const taps = followTaps({ open, failed: vi.fn(), cancelOpen });
    taps.tap("n-1", async () => ({ chat: { id: "a" } }));
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith("a"));
    taps.tap("n-2", () => new Promise(() => {}));
    expect(cancelOpen).toHaveBeenCalledTimes(1);

    const other = followTaps({ open, failed: vi.fn(), cancelOpen });
    other.tap("n-3", async () => ({ chat: { id: "c" } }));
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith("c"));
    other.stop();
    expect(cancelOpen).toHaveBeenCalledTimes(2);
  });

  it("catch an open that fails, say so, and let the same tap try again", async () => {
    // Vitest fails the run on an unhandled rejection.
    const error = new Error("navigation broke");
    const open = vi.fn<(id: string) => Promise<boolean>>().mockRejectedValueOnce(error);
    open.mockResolvedValue(true);
    const failed = vi.fn<(failure: unknown, retry: () => void) => void>();
    const cancelOpen = vi.fn();
    const taps = followTaps({ open, failed, cancelOpen });
    taps.tap("n-1", async () => ({ chat: { id: "a" } }));
    await vi.waitFor(() =>
      expect(failed).toHaveBeenCalledWith({ failure: "failed", error }, expect.any(Function)),
    );
    expect(cancelOpen).toHaveBeenCalledTimes(1);

    taps.tap("n-1", async () => ({ chat: { id: "a" } }));
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(2));
    await new Promise((r) => setTimeout(r, 0));
  });

  it("open the latest tap's chat, never an earlier one that comes later", async () => {
    const { open, failed, taps } = follow();
    const first = later<{ chat: { id: string } }>();
    const second = later<{ chat: { id: string } }>();
    taps.tap("n-1", () => first.promise);
    taps.tap("n-2", () => second.promise);
    second.resolve({ chat: { id: "b" } });
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith("b"));
    first.resolve({ chat: { id: "a" } });
    await new Promise((r) => setTimeout(r, 0));
    expect(open.mock.calls).toEqual([["b"]]);
    expect(failed).not.toHaveBeenCalled();
  });

  it("don't open the same notification twice, nor start it again while it's being found", async () => {
    const { open, taps } = follow();
    const found = later<{ chat: { id: string } }>();
    const chat = vi.fn(() => found.promise);
    taps.tap("n-1", chat);
    taps.tap("n-1", chat);
    found.resolve({ chat: { id: "a" } });
    await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    taps.tap("n-1", chat);
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it("say why one failed, and can try it again, or be tapped again", async () => {
    const { open, failed, taps } = follow();
    let result: { chat: { id: string } } | { failure: "timeout" } = { failure: "timeout" };
    const chat = vi.fn(async () => result);
    taps.tap("n-1", chat);
    await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(1));
    expect(failed.mock.calls[0][0]).toEqual({ failure: "timeout" });
    expect(open).not.toHaveBeenCalled();

    taps.tap("n-1", chat);
    await vi.waitFor(() => expect(failed).toHaveBeenCalledTimes(2));

    result = { chat: { id: "a" } };
    failed.mock.calls[1][1]();
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith("a"));
  });

  it("report a chat that couldn't be looked for as failed", async () => {
    const { failed, taps } = follow();
    const error = new Error("No gateway");
    taps.tap("n-1", () => Promise.reject(error));
    await vi.waitFor(() =>
      expect(failed).toHaveBeenCalledWith({ failure: "failed", error }, expect.any(Function)),
    );
  });

  it("open the chat already on screen, for the app to show its end", async () => {
    const chat = { id: "c", sessionId: "agent:scout:otter:plan" } as Conversation;
    useChats.setState({ conversations: [chat], watched: chat.id });
    const { open, taps } = follow();
    const pointer = pushPointer(
      {
        kind: "agent",
        userId: "u",
        pointer: { kind: "message", agentId: "scout", sessionKey: chat.sessionId },
      },
      "u",
    )!;
    taps.tap("n-1", () => pushedChat(pointer));
    await vi.waitFor(() => expect(open).toHaveBeenCalledWith("c"));
  });

  it("open nothing once stopped", async () => {
    const { open, taps } = follow();
    const found = later<{ chat: { id: string } }>();
    taps.tap("n-1", () => found.promise);
    taps.stop();
    found.resolve({ chat: { id: "a" } });
    await new Promise((r) => setTimeout(r, 0));
    expect(open).not.toHaveBeenCalled();
  });
});
