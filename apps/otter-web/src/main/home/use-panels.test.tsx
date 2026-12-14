// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { useRightPanel } from "./use-panels";
import type { HomeRoutes } from "./use-routes";

vi.mock("./use-browser", () => ({}));
vi.mock("../features", () => ({ features: { browser: true } }));
vi.mock("../theme/interface-settings", () => ({}));
vi.mock("../panel-animations", () => ({}));
vi.mock("@otter/client/usage", () => ({}));

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("switches the right panel without losing its selection in Settings or the Agents workspace", () => {
  const routes = {
    settings: { settingsRoute: null, dismissSettings: vi.fn() },
    space: { kind: "mail" },
  } as unknown as HomeRoutes;
  const leaveWorkspace = vi.fn();
  const { result, rerender, unmount } = renderHook(
    ({ hasCalendars, space, settings }) =>
      useRightPanel(
        {
          ...routes,
          space: { kind: space } as HomeRoutes["space"],
          settings: { ...routes.settings, settingsRoute: settings },
        },
        hasCalendars,
        leaveWorkspace,
      ),
    {
      initialProps: {
        hasCalendars: true,
        space: "mail",
        settings: null as HomeRoutes["settings"]["settingsRoute"],
      },
    },
  );
  expect(result.current.visible).toBeNull();
  act(() => result.current.select("agent"));
  expect(result.current.visible).toBe("agent");
  act(() => {
    result.current.toggleCalendarPanel();
  });
  expect(result.current.visible).toBe("calendar");
  rerender({ hasCalendars: false, space: "mail", settings: null });
  expect(result.current.visible).toBeNull();
  expect(result.current.toggleCalendarPanel()).toBe(false);
  rerender({ hasCalendars: true, space: "chats", settings: null });
  expect(result.current.visible).toBeNull();
  expect(result.current.selected).toBe("calendar");
  rerender({
    hasCalendars: true,
    space: "mail",
    settings: { pane: "appearance" } as HomeRoutes["settings"]["settingsRoute"],
  });
  expect(result.current.visible).toBeNull();
  unmount();
  const restored = renderHook(() => useRightPanel(routes, true, leaveWorkspace));
  expect(restored.result.current.visible).toBe("calendar");
  act(() => {
    restored.result.current.toggleCalendarPanel();
  });
  expect(restored.result.current.visible).toBeNull();
  expect(localStorage.getItem("gmail:right-panel")).toBeNull();
});
