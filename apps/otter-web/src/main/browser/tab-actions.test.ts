import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  closePageRef,
  closeTab,
  ensureChatPage,
  newTab,
  pinTab,
  selectTab,
  setTabWaiting,
  updateTab,
  useBrowser,
} from "@otter/browser/ui/store";
import { closeChatTab } from "@otter/client/agents/chat-store";
import {
  closeActiveBrowserTab,
  closeBrowserTab,
  closePanelTab,
  registerPanelClose,
  takeBack,
} from "./tab-actions";

vi.mock("@otter/client/agents/chat-store", () => ({ closeChatTab: vi.fn() }));

const invoke = vi.fn(async () => {});
beforeEach(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  vi.stubGlobal("desktopBridge", { invoke });
  useBrowser.setState({ tabs: [], activeId: null, revealed: 0 });
});

afterEach(() => {
  closePageRef.current = closeTab;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("browser close handlers", () => {
  it("releases ⌘W and page-close callbacks without clearing a newer registration", () => {
    const id = newTab();
    const ref = { current: null as (() => boolean) | null };
    const old = vi.fn(),
      current = vi.fn();
    const stop = registerPanelClose(ref, old);
    const fromOldPage = closePageRef.current;
    const oldShortcut = ref.current!;
    const release = registerPanelClose(ref, current);
    stop();
    expect(oldShortcut()).toBe(false);
    fromOldPage(id);
    expect(old).not.toHaveBeenCalled();
    expect(ref.current?.()).toBe(true);
    expect(current).toHaveBeenCalledWith(id);
    release();
    expect(ref.current).toBeNull();
    expect(closePageRef.current).toBe(closeTab);
    closePageRef.current(id);
    expect(useBrowser.getState().tabs).toHaveLength(0);
  });

  it("leaves a pinned tab in the module, then closes the last panel page", () => {
    const id = newTab();
    pinTab(id);
    expect(closeActiveBrowserTab()).toBe(true);
    expect(closeActiveBrowserTab()).toBe(false);
    expect(useBrowser.getState()).toMatchObject({ activeId: null, tabs: [{ id, pinned: true }] });
    const close = vi.fn();
    closePanelTab(id, undefined, [], close);
    expect(close).toHaveBeenCalledOnce();
    expect(useBrowser.getState().tabs).toHaveLength(0);
  });

  it("selects the most recent visible page and ignores a different chat's tabs", () => {
    const one = newTab();
    newTab();
    const last = newTab();
    ensureChatPage("other", "x", "", "");
    const close = vi.fn();
    closePanelTab("other|x", "shown", [], close);
    closePanelTab(last, "shown", ["other|x", one], close);
    expect(useBrowser.getState().activeId).toBe(one);
    expect(useBrowser.getState().tabs.some((tab) => tab.id === "other|x")).toBe(true);
    expect(closeChatTab).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });

  it("never selects a page removed by an onStop callback", () => {
    const one = newTab();
    const two = newTab();
    const last = newTab();
    setTabWaiting(last, { text: "Working", onStop: () => closeTab(one) });
    closePanelTab(last, undefined, [one], vi.fn());
    expect(useBrowser.getState().activeId).toBe(two);
  });

  it("keeps a page opened by a closing tab", () => {
    const one = newTab();
    const last = newTab();
    setTabWaiting(last, { text: "Working", onStop: () => newTab() });
    closePanelTab(last, undefined, [one], vi.fn());
    expect(useBrowser.getState().activeId).toBe(useBrowser.getState().tabs[1].id);
  });
});

describe("agent pages", () => {
  it("closes a chat page in both places and returns to a user page", () => {
    const id = newTab();
    ensureChatPage("chat", "doc", "", "");
    selectTab("chat|doc");
    expect(closeActiveBrowserTab()).toBe(true);
    expect(closeChatTab).toHaveBeenCalledWith("chat", "doc");
    expect(useBrowser.getState()).toMatchObject({ activeId: id, tabs: [{ id }] });
  });

  it("leaves the start page in place when closing a background chat tab", () => {
    const pinned = newTab();
    pinTab(pinned);
    ensureChatPage("chat", "doc", "", "");
    selectTab(null);
    closeBrowserTab(useBrowser.getState().tabs[1]);
    expect(useBrowser.getState()).toMatchObject({ activeId: null, tabs: [{ id: pinned }] });
  });

  it("takes control of the current webview, once, for the same chat tab", () => {
    ensureChatPage("chat", "doc", "", "");
    const page = useBrowser.getState().tabs[0];
    updateTab(page.id, { pageId: 99 });
    expect(takeBack(page)).toBe(true);
    expect(invoke).toHaveBeenCalledWith("browser:holdForUser", 99);
    expect(takeBack(page)).toBe(false);
    expect(closeChatTab).toHaveBeenCalledOnce();
    expect(useBrowser.getState().tabs[0].chatId).toBeUndefined();
  });

  it("ignores an old chat menu after ownership changes", () => {
    ensureChatPage("first", "doc", "", "");
    const page = useBrowser.getState().tabs[0];
    updateTab(page.id, { chatId: "second", chatTabId: "new" });
    closeBrowserTab(page);
    expect(takeBack(page)).toBe(false);
    expect(closeChatTab).not.toHaveBeenCalled();
    expect(useBrowser.getState().tabs[0].chatId).toBe("second");
  });
});
