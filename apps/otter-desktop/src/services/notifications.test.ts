import { beforeEach, expect, it, vi } from "vite-plus/test";
import type { AgentNotifications } from "../os/types.ts";
import { dismissNotification, showNotification } from "./notifications.ts";

const fixture = vi.hoisted(() => ({
  actions: vi.fn(),
  post: vi.fn<AgentNotifications["post"]>(async () => {}),
  remove: vi.fn(),
  respond: undefined as Parameters<AgentNotifications["onResponse"]>[0] | undefined,
  native: true,
  fallback: undefined as import("node:events").EventEmitter | undefined,
}));
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    clipboard: {},
    Notification: class extends EventEmitter {
      static isSupported = () => true;
      show() {
        fixture.fallback = this;
      }
      close() {
        this.emit("close");
      }
    },
  };
});
vi.mock("../os/index.ts", () => ({
  hostOS: {
    agentNotifications: () =>
      fixture.native
        ? {
            onResponse: (callback: Parameters<AgentNotifications["onResponse"]>[0]) => {
              fixture.respond = callback;
            },
            post: fixture.post,
            remove: fixture.remove,
          }
        : null,
  },
}));
vi.mock("../logger.ts", () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));
vi.mock("../menu-bar.ts", () => ({ openMeeting: vi.fn() }));
vi.mock("../windows/main-window.ts", () => {
  const win = { webContents: { send: fixture.actions } };
  return { getMainWindow: () => win, focusMainWindow: async () => win };
});

const ask = (owner: string) =>
  showNotification(
    {
      category: "agent",
      id: "request",
      chat: "same-chat",
      owner,
      title: "Test",
      actions: ["Approve", "Deny"],
      agent: { id: "same-agent", name: "Fixture" },
    },
    vi.fn(),
  );

beforeEach(() => {
  fixture.native = true;
  fixture.actions.mockClear();
  fixture.post.mockClear();
  fixture.remove.mockClear();
});

it("never delivers a dismissed native response to a new login with the same chat and ask ids", async () => {
  ask("previous");
  await Promise.resolve();
  const old = fixture.post.mock.calls[0]![0];
  dismissNotification({ owner: "previous" });
  expect(fixture.remove).toHaveBeenCalledWith([old.id]);
  ask("current");
  await Promise.resolve();
  const next = fixture.post.mock.calls[1]![0];
  expect(next.id).not.toBe(old.id);
  fixture.respond!({ id: old.id, chat: old.chat, reply: "old reply" });
  fixture.respond!({ id: next.id, chat: "other-chat", action: 0 });
  expect(fixture.actions).not.toHaveBeenCalled();
  fixture.respond!({ id: next.id, chat: next.chat, action: 1 });
  fixture.respond!({ id: next.id, chat: next.chat, action: 0 });
  expect(fixture.actions).toHaveBeenCalledExactlyOnceWith("notification:action", {
    id: "request",
    owner: "current",
    chat: "same-chat",
    action: "Deny",
  });
});

it("drops a notification dismissed before its native post", async () => {
  ask("previous");
  dismissNotification({ owner: "previous" });
  await Promise.resolve();
  expect(fixture.post).not.toHaveBeenCalled();
});

it("keeps the original owner on Electron notification actions and navigation", async () => {
  fixture.native = false;
  ask("previous");
  const old = fixture.fallback!;
  dismissNotification({ owner: "previous" });
  ask("current");
  old.emit("reply", { reply: "late reply" });
  expect(fixture.actions).not.toHaveBeenCalled();
  fixture.fallback!.emit("reply", { reply: "current reply" });
  expect(fixture.actions).toHaveBeenCalledExactlyOnceWith("notification:action", {
    id: "request",
    owner: "current",
    chat: "same-chat",
    reply: "current reply",
  });
  ask("current");
  fixture.fallback!.emit("click");
  await Promise.resolve();
  expect(fixture.actions).toHaveBeenLastCalledWith("agent:openChat", {
    id: "same-chat",
    owner: "current",
  });
});
