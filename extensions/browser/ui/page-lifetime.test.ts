import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import type { Webview } from "./use-browser-page";

const listeners = new Map<string, (params: unknown) => void>();

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  vi.stubGlobal("desktopBridge", {
    invoke: vi.fn(async () => {}),
    on: (name: string, handler: (params: unknown) => void) => {
      listeners.set(name, handler);
      return () => listeners.delete(name);
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  listeners.clear();
  vi.unstubAllGlobals();
});

function webview(id: number) {
  const view = Object.assign(new EventTarget(), {
    getWebContentsId: () => id,
    canGoBack: () => true,
    canGoForward: () => false,
  }) as Webview;
  const fire = (name: string, params: object = {}) =>
    view.dispatchEvent(Object.assign(new Event(name), params));
  const status = { setHistory: vi.fn(), setFailure: vi.fn(), setCrashed: vi.fn() };
  return { view, fire, status };
}

it("keeps a page local to its WebContents and releases its agent state on unmount", async () => {
  const { watchWebview } = await import("./use-browser-page");
  const { openTab, updateTab, useBrowser } = await import("./store");
  const id = openTab("https://example.test/");
  const page = () => useBrowser.getState().tabs[0];
  const { view, fire, status } = webview(43);
  const close = watchWebview(view, id, status);
  fire("dom-ready");
  expect(status.setHistory).toHaveBeenLastCalledWith({ back: true, forward: false });
  expect(page().pageId).toBe(43);
  updateTab(id, { control: "user", working: true });
  fire("did-start-loading");
  expect(page().loading).toBe(true);
  close();
  fire("dom-ready");
  fire("page-title-updated", { title: "Stale title" });
  fire("did-start-loading");
  expect(page()).toMatchObject({
    loading: false,
    pageId: undefined,
    control: undefined,
    working: undefined,
    title: "example.test",
  });
  expect(status.setHistory).toHaveBeenCalledOnce();
});

it("does not clear a replacement page when an earlier view detaches", async () => {
  const { watchWebview } = await import("./use-browser-page");
  const { openTab, useBrowser } = await import("./store");
  const id = openTab("https://example.test/");
  const first = webview(10),
    second = webview(11);
  const closeFirst = watchWebview(first.view, id, first.status);
  first.fire("dom-ready");
  const closeSecond = watchWebview(second.view, id, second.status);
  second.fire("dom-ready");
  second.fire("did-start-loading");
  closeFirst();
  expect(useBrowser.getState().tabs[0]).toMatchObject({ pageId: 11, loading: true });
  closeSecond();
});

it("does not mark the whole page failed when a frame or superseded navigation fails", async () => {
  const { watchWebview } = await import("./use-browser-page");
  const { openTab } = await import("./store");
  const id = openTab("https://example.test/");
  const { view, fire, status } = webview(15);
  const close = watchWebview(view, id, status);
  fire("did-fail-load", { isMainFrame: false, errorCode: -1 });
  fire("did-fail-load", { isMainFrame: true, errorCode: -3 });
  expect(status.setFailure).not.toHaveBeenCalled();
  fire("did-fail-load", { isMainFrame: true, errorCode: -2, errorDescription: "Offline" });
  expect(status.setFailure).toHaveBeenLastCalledWith("Offline");
  close();
});

it("drops delayed activity on page closure and removes live listeners on shutdown", async () => {
  const { watchPageActivity } = await import("./page-activity");
  const { openTab, updateTab, closeTab, useBrowser } = await import("./store");
  const id = openTab("https://example.test/");
  updateTab(id, { pageId: 18 });
  const stop = watchPageActivity(useBrowser);
  vi.useFakeTimers();
  const work = (working: boolean) =>
    listeners.get("browser:agentWorking")?.({ webContentsId: 18, working });
  work(true);
  work(false);
  expect(vi.getTimerCount()).toBe(1);
  vi.advanceTimersByTime(600);
  work(true);
  vi.advanceTimersByTime(1500);
  expect(useBrowser.getState().tabs[0].working).toBe(true);
  work(false);
  closeTab(id);
  expect(vi.getTimerCount()).toBe(0);
  work(false);
  expect(vi.getTimerCount()).toBe(0);
  stop();
  expect(listeners.size).toBe(0);
});
