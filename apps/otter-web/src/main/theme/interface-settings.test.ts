// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vite-plus/test";
import { act, renderHook } from "@testing-library/react";
import {
  SHOW_MODULE_INDICATORS,
  setInterfaceToggle,
  useInterfaceToggle,
  setRootLayout,
  startInterfaceSettings,
} from "./interface-settings";

vi.mock("@otter/client/preferences", () => ({
  setSyncedPreference: (key: string, value: string) => localStorage.setItem(key, value),
}));

afterEach(() => {
  localStorage.clear();
});

it("defaults to inset and reapplies the chosen root layout at startup", () => {
  const root = document.documentElement;
  const stop = startInterfaceSettings();
  expect(root.dataset.rootLayout).toBe("inset");
  setRootLayout("edge");
  expect(root.dataset.rootLayout).toBe("edge");
  stop();
  delete root.dataset.rootLayout;
  const restart = startInterfaceSettings();
  expect(root.dataset.rootLayout).toBe("edge");
  setRootLayout("inset");
  expect(root.dataset.rootLayout).toBe("inset");
  restart();
});

it("handles synced layout changes independently of the mail layout", () => {
  localStorage.setItem("otter:mail-layout", "full");
  const stop = startInterfaceSettings();
  for (const [value, expected] of [
    ["edge", "edge"],
    ["unknown", "inset"],
  ]) {
    localStorage.setItem("otter:root-layout", value);
    window.dispatchEvent(new StorageEvent("storage", { key: "otter:root-layout" }));
    expect(document.documentElement.dataset.rootLayout).toBe(expected);
    expect(localStorage.getItem("otter:mail-layout")).toBe("full");
  }
  stop();
});

it("keeps module indicators off until enabled and follows synced changes", () => {
  const { result, unmount } = renderHook(() => useInterfaceToggle(SHOW_MODULE_INDICATORS));
  expect(result.current).toBe(false);
  act(() => setInterfaceToggle(SHOW_MODULE_INDICATORS, true));
  expect(result.current).toBe(true);
  act(() => {
    localStorage.removeItem(SHOW_MODULE_INDICATORS.key);
    window.dispatchEvent(new StorageEvent("storage", { key: SHOW_MODULE_INDICATORS.key }));
  });
  expect(result.current).toBe(false);
  unmount();
});
