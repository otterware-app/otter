// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vite-plus/test";
import { setRootLayout, startInterfaceSettings } from "./interface-settings";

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
