// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { useSidebarPeek } from "./sidebar-peek";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it.each(["drop", "dragend"])("cancels the delayed peek on %s", (event) => {
  const { result } = renderHook(() => useSidebarPeek(true));
  act(() => result.current.hover(true));
  act(() => window.dispatchEvent(new Event(event)));
  act(() => vi.advanceTimersByTime(200));
  expect(result.current.open).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps the peek while its menu is open and drops the retry on unmount", () => {
  const { result, unmount } = renderHook(() => useSidebarPeek(true));
  act(() => result.current.hover(true));
  act(() => vi.advanceTimersByTime(120));
  const menu = document.createElement("div");
  menu.setAttribute("role", "menu");
  document.body.append(menu);
  act(() => result.current.hover(false));
  act(() => vi.advanceTimersByTime(200));
  expect(result.current.open).toBe(true);
  expect(vi.getTimerCount()).toBe(1);
  menu.remove();
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it.each([50, 150])(
  "clears pending and open previews on entering Settings after %ims",
  (elapsed) => {
    const { result, rerender } = renderHook(useSidebarPeek, { initialProps: true });
    act(() => result.current.hover(true));
    act(() => vi.advanceTimersByTime(elapsed));
    rerender(false);
    act(() => vi.advanceTimersByTime(200));
    rerender(true);
    expect(result.current.open).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  },
);
