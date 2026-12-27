// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

vi.mock("./browser-view", () => ({ BrowserPage: () => null }));

import { PageHost } from "./page-host";
import { openTab, updateTab, useBrowser } from "./store";

it("keeps an unseen page drawn, behind the app, only while an agent works in it", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const id = openTab("https://example.test/");
  useBrowser.setState((s) => ({ tabs: s.tabs.map((tab) => ({ ...tab, keep: true })) }));
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(<PageHost compact={false} />));
  const { style } = container.querySelector<HTMLElement>("[data-browser-page]")!;
  expect(style.left).toBe("-100000px");
  act(() => updateTab(id, { working: true }));
  expect(style).toMatchObject({ left: "0px", zIndex: "-1", opacity: "0.01", maxWidth: "100vw" });
  act(() => updateTab(id, { working: false }));
  expect(style).toMatchObject({ left: "-100000px", zIndex: "", opacity: "" });
  act(() => root.unmount());
});
