// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { openTab, useBrowser } from "@otter/extension-browser/ui/store";
import { useBrowserDisplay, useHomeBrowser } from "./use-browser";
import type { HomeModules } from "./use-modules";
import type { HomeRoutes } from "./use-routes";

vi.mock("../features", () => ({ features: { browser: true } }));
vi.mock("../keybindings/dispatch", () => ({ useCommandHandlers: vi.fn() }));
vi.mock("@otter/client/usage", () => ({ track: vi.fn(), countSpace: vi.fn() }));
vi.mock("@otter/extension-browser/ui/store", async (original) => ({
  ...(await original<typeof import("@otter/extension-browser/ui/store")>()),
  useBrowserEvents: vi.fn(),
}));

afterEach(() => {
  cleanup();
  useBrowser.setState(useBrowser.getInitialState());
  localStorage.clear();
});

function browserAt(canSplit: boolean) {
  const routes = { settings: { dismissSettings: vi.fn() } } as unknown as HomeRoutes;
  const modules = { isChats: false, isBrowserModule: false } as HomeModules;
  return renderHook(
    ({ room, agent }) =>
      useHomeBrowser(
        routes,
        modules,
        agent ? { chatId: "chat" } : null,
        useBrowserDisplay(routes, modules),
        room,
      ),
    { initialProps: { room: canSplit, agent: false } },
  );
}

it("keeps the active side when a panel or window resize folds the split into tabs", () => {
  const { getByText, getByLabelText, getByRole } = render(
    <>
      <div data-mail-workspace="">
        Message
        <div role="separator" />
      </div>
      <div data-browser-page="">
        <input aria-label="Address" />
      </div>
      <button>Agent</button>
    </>,
  );
  const { result, rerender } = browserAt(true);
  act(() => {
    openTab("https://example.com");
  });
  expect(result.current.fullView).toBe(false);
  act(() => {
    const { tabs } = useBrowser.getState();
    useBrowser.setState({
      tabs: [...tabs, { ...tabs[0]!, id: "agent-page", chatId: "chat", keep: true }],
    });
  });
  fireEvent.pointerDown(getByText("Agent"));
  rerender({ room: false, agent: true });
  expect(useBrowser.getState().activeId).not.toBe("agent-page");
  expect(result.current.homeShown).toBe(true);
  rerender({ room: true, agent: false });
  fireEvent.focusIn(getByLabelText("Address"));
  fireEvent.pointerDown(getByRole("separator"));
  rerender({ room: false, agent: false });
  expect(result.current.homeShown).toBe(false);
  rerender({ room: true, agent: false });
  fireEvent.wheel(getByText("Message"));
  rerender({ room: false, agent: false });
  expect(result.current.homeShown).toBe(true);
  expect(localStorage.getItem("gmail:browser-full")).toBeNull();
});

it("brings a new link forward in tabs and honors explicit full view", () => {
  const { result, rerender } = browserAt(false);
  act(() => {
    openTab("https://example.com");
  });
  expect(result.current.fullView).toBe(true);
  expect(result.current.homeShown).toBe(false);
  act(() => result.current.showHome());
  expect(result.current.homeShown).toBe(true);
  act(() => {
    openTab("https://example.org");
  });
  expect(result.current.homeShown).toBe(false);
  rerender({ room: true, agent: false });
  expect(result.current.fullView).toBe(false);
  act(() => result.current.setFullView(true));
  expect(result.current.fullView).toBe(true);
  expect(result.current.homeShown).toBe(false);
});
