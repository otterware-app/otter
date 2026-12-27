// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { CHATS_SPACE } from "@otter/client/places";
import { useChats } from "@otter/extension-agents/client/chat-store";
import type { HomeRoutes } from "./use-routes";
import { useHomeAgent } from "./use-agent";

vi.hoisted(() => {
  window.desktopBridge = { platform: "web" } as typeof window.desktopBridge;
});
vi.mock("@otter/client/bridge", async (original) => ({
  ...(await original<object>()),
  listen: () => () => {},
}));
vi.mock("../features", () => ({ features: { browser: false } }));
vi.mock("../keybindings/dispatch", () => ({
  useCommandHandlers: () => {},
  useCommandScope: () => {},
}));
vi.mock("@otter/extension-agents/client/agent-providers", () => ({
  useChatProvider: () => ({ selectedId: "agent" }),
}));
vi.mock("@otter/extension-agents/client/chat-store", async (original) => ({
  ...(await original<object>()),
  useChatEvents: () => {},
  newChat: () => {
    useChats.setState({ activeId: "blank" });
    return "blank";
  },
  showChat: (id: string) => useChats.setState({ activeId: id }),
}));

const owner = { id: "one", userId: "one", legacy: false };
const go = vi.fn();
const select = vi.fn();
const input = document.createElement("textarea");
type Screen = { label: string | null; settings?: boolean; panel?: boolean };

function useScreen({ label, settings = false, panel = false }: Screen) {
  const routes: HomeRoutes = {
    space: label ? { kind: "chats", id: CHATS_SPACE } : null,
    mailLoc: label
      ? { mailbox: CHATS_SPACE, label, messageId: null, account: null, focusId: null }
      : null,
    initialized: true,
    go,
    leaveSettings: vi.fn(),
    dismissOverlay: vi.fn(),
    settings: {
      settingsRoute: settings ? { pane: "general" } : null,
      openSettings: vi.fn(),
      dismissSettings: vi.fn(),
    },
    compose: {
      composeOpen: false,
      mailtoSeq: 0,
      mailtoPrefill: null,
      openCompose: vi.fn(),
      closeCompose: vi.fn(),
    },
  };
  const shown = panel ? "agent" : null;
  return useHomeAgent(routes, vi.fn(), {
    selected: shown,
    visible: shown,
    select,
    toggleCalendarPanel: vi.fn(),
    hasCalendars: false,
  });
}

function show(initialProps: Screen) {
  const hook = renderHook(useScreen, { initialProps });
  hook.result.current.chatInputRef.current = input;
  return hook;
}
const frame = () => act(() => vi.advanceTimersByTime(20));

beforeEach(() => {
  vi.useFakeTimers();
  document.body.append(input);
  useChats.setState({ owner, activeId: "old" });
});
afterEach(() => {
  cleanup();
  input.remove();
  vi.useRealTimers();
  vi.clearAllMocks();
  useChats.setState({ owner: null, activeId: "" });
});

it("focuses a new chat's composer in the workspace, and again when it's already open", () => {
  const { result, rerender } = show({ label: "old" });
  act(() => result.current.startNewChat());
  expect(go).toHaveBeenCalledExactlyOnceWith({ label: "blank" }, false);
  rerender({ label: "blank" });
  frame();
  expect(document.activeElement).toBe(input);
  input.blur();
  act(() => result.current.startNewChat());
  frame();
  expect(document.activeElement).toBe(input);
});

it("replaces the new chat address and focuses its composer", () => {
  const { rerender } = show({ label: "new" });
  expect(go).toHaveBeenCalledExactlyOnceWith({ label: "blank" }, true);
  rerender({ label: "blank" });
  frame();
  expect(document.activeElement).toBe(input);
});

it("focuses a new chat in the side panel without leaving the page", () => {
  const { result, rerender } = show({ label: null });
  act(() => result.current.startNewChat());
  expect(go).not.toHaveBeenCalled();
  expect(select).toHaveBeenCalledWith("agent");
  rerender({ label: null, panel: true });
  frame();
  expect(document.activeElement).toBe(input);
});

it("leaves focus alone when existing chats open", () => {
  const { rerender } = show({ label: "old" });
  rerender({ label: "other" });
  frame();
  expect(document.activeElement).toBe(document.body);
});

it.each([
  ["another chat", { label: "other" }],
  ["Scheduled", { label: "scheduled" }],
  ["Settings", { label: "blank", settings: true }],
  ["mail", { label: null }],
] satisfies [string, Screen][])("drops the pending focus on moving to %s", (_, next) => {
  const { result, rerender } = show({ label: "old" });
  act(() => result.current.startNewChat());
  rerender(next);
  frame();
  expect(document.activeElement).toBe(document.body);
});

it("drops the pending focus when the account changes", () => {
  const { result, rerender } = show({ label: "old" });
  act(() => result.current.startNewChat());
  rerender({ label: "blank" });
  act(() => useChats.setState({ owner: { ...owner, id: "two" } }));
  frame();
  expect(document.activeElement).toBe(document.body);
});
