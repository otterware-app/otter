// @vitest-environment jsdom
import { StrictMode } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { appApi } from "../app-api";
import { useWindowClose } from "./use-commands";

vi.mock("../app-api", () => ({ appApi: { closeMainWindow: vi.fn() } }));
vi.mock("../keybindings/dispatch", () => ({}));
vi.mock("../keybindings/commands", () => ({}));
vi.mock("@otter/extension-mail/client/capabilities", () => ({}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("routes ⌘W once through live tab owners, then the agent window and finally the main window", () => {
  const listeners = new Set<() => void>();
  vi.stubGlobal("desktopBridge", {
    on: (channel: string, fn: () => void) => {
      expect(channel).toBe("window:closeRequest");
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  });
  const closeChat = vi.fn();
  const { result, rerender, unmount } = renderHook(
    (chatWindowShown: boolean) => useWindowClose({ chatWindowShown, closeChat }),
    { initialProps: true, wrapper: StrictMode },
  );
  const request = () => listeners.forEach((fn) => fn());
  expect(listeners.size).toBe(1);
  const module = vi.fn(() => true),
    panel = vi.fn(() => true),
    workspace = vi.fn(() => true);
  result.current.browserModule.current = module;
  result.current.browser.current = panel;
  result.current.workspace.current = workspace;
  request();
  expect(module).toHaveBeenCalledOnce();
  expect(panel).not.toHaveBeenCalled();
  result.current.browserModule.current = null;
  request();
  expect(panel).toHaveBeenCalledOnce();
  expect(workspace).not.toHaveBeenCalled();
  panel.mockReturnValue(false);
  request();
  expect(workspace).toHaveBeenCalledOnce();
  expect(closeChat).not.toHaveBeenCalled();
  workspace.mockReturnValue(false);
  request();
  expect(closeChat).toHaveBeenCalledOnce();
  expect(appApi.closeMainWindow).not.toHaveBeenCalled();
  rerender(false);
  request();
  expect(appApi.closeMainWindow).toHaveBeenCalledOnce();
  unmount();
  expect(listeners.size).toBe(0);
});
