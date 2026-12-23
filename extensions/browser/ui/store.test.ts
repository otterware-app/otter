import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const readSaved = S.decodeUnknownSync(
  S.fromJsonString(
    S.Struct({ tabs: S.Array(S.Record(recordKey, S.Unknown)), activeId: S.NullOr(S.String) }),
  ),
);

let storage: Map<string, string>;

beforeEach(() => {
  vi.resetModules();
  storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
  });
  vi.stubGlobal("window", { desktopBridge: { features: { browser: true } } });
});
afterEach(() => vi.unstubAllGlobals());

describe("closing browser tabs", () => {
  it("creates and reveals a fresh tab on each New Tab request, even with another start page open", async () => {
    const { newTab, useBrowser } = await import("./store");
    const firstId = newTab();
    const secondId = newTab();
    const state = useBrowser.getState();
    expect(state.tabs).toHaveLength(2);
    expect(firstId).toBe(state.tabs[0].id);
    expect(secondId).toBe(state.tabs[1].id);
    expect(state.tabs[0].id).not.toBe(state.tabs[1].id);
    expect(state.activeId).toBe(state.tabs[1].id);
    expect(state.revealed).toBe(2);
  });

  it("keeps selecting a remaining page when closing from the left", async () => {
    const { openTab, selectTab, closeTab, useBrowser } = await import("./store");
    const firstId = openTab("https://example.com/first");
    const secondId = openTab("https://example.com/second");
    const thirdId = openTab("https://example.com/third");
    expect(useBrowser.getState().tabs.map((tab) => tab.id)).toEqual([firstId, secondId, thirdId]);
    selectTab(firstId);
    closeTab(firstId);
    expect(useBrowser.getState().activeId).toBe(secondId);
    closeTab(secondId);
    expect(useBrowser.getState().activeId).toBe(thirdId);
    closeTab(thirdId);
    expect(useBrowser.getState().activeId).toBeNull();
    expect(useBrowser.getState().tabs).toEqual([]);
  });

  it("prefers the left page and preserves the selection when closing a background page", async () => {
    const { openTab, selectTab, closeTab, useBrowser } = await import("./store");
    openTab("https://example.com/first");
    openTab("https://example.com/second");
    openTab("https://example.com/third");
    const [first, second, third] = useBrowser.getState().tabs;
    selectTab(second.id);
    closeTab(second.id);
    expect(useBrowser.getState().activeId).toBe(first.id);
    closeTab(third.id);
    expect(useBrowser.getState().activeId).toBe(first.id);
    expect(useBrowser.getState().tabs.map((tab) => tab.id)).toEqual([first.id]);
  });
});

describe("pinned browser tabs", () => {
  it("pins, unpins, and toggles tabs while keeping pinned tabs grouped before unpinned tabs", async () => {
    const {
      openTab,
      pinTab,
      unpinTab,
      togglePinTab,
      pinnedBrowserTabs,
      unpinnedBrowserTabs,
      panelTabs,
      ensureChatPage,
      useBrowser,
    } = await import("./store");

    const a = openTab("https://a.example/");
    const b = openTab("https://b.example/");
    const c = openTab("https://c.example/");
    ensureChatPage("chat-1", "t1", "https://chat.example/", "Chat");

    pinTab(c);
    let state = useBrowser.getState();
    expect(pinnedBrowserTabs(state.tabs).map((t) => t.id)).toEqual([c]);
    expect(unpinnedBrowserTabs(state.tabs).map((t) => t.id)).toEqual([a, b]);
    expect(panelTabs(state.tabs).map((t) => t.id)).toEqual([c, a, b]);
    expect(state.tabs[0]).toMatchObject({
      id: c,
      pinned: true,
      pinnedUrl: "https://c.example/",
    });

    pinTab(b);
    state = useBrowser.getState();
    expect(pinnedBrowserTabs(state.tabs).map((t) => t.id)).toEqual([c, b]);
    expect(unpinnedBrowserTabs(state.tabs).map((t) => t.id)).toEqual([a]);

    // Chat pages cannot be pinned.
    const chatTab = state.tabs.find((t) => t.chatId === "chat-1")!;
    pinTab(chatTab.id);
    expect(pinnedBrowserTabs(useBrowser.getState().tabs).map((t) => t.id)).toEqual([c, b]);

    // Unpin moves tab to the start of the unpinned group and clears pinned/pinnedUrl.
    unpinTab(c);
    state = useBrowser.getState();
    expect(pinnedBrowserTabs(state.tabs).map((t) => t.id)).toEqual([b]);
    expect(unpinnedBrowserTabs(state.tabs).map((t) => t.id)).toEqual([c, a]);
    const unpinnedC = state.tabs.find((t) => t.id === c)!;
    expect(unpinnedC.pinned).toBeUndefined();
    expect(unpinnedC.pinnedUrl).toBeUndefined();

    // Toggle pins then unpins.
    togglePinTab(a);
    expect(pinnedBrowserTabs(useBrowser.getState().tabs).map((t) => t.id)).toEqual([b, a]);
    togglePinTab(a);
    expect(pinnedBrowserTabs(useBrowser.getState().tabs).map((t) => t.id)).toEqual([b]);
    expect(unpinnedBrowserTabs(useBrowser.getState().tabs).map((t) => t.id)).toEqual([a, c]);
  });

  it("captures pinnedUrl automatically when a pinned blank tab first navigates", async () => {
    const { newTab, pinTab, updateTab, useBrowser } = await import("./store");

    const id = newTab();
    pinTab(id);
    expect(useBrowser.getState().tabs[0]).toMatchObject({ id, pinned: true });
    expect(useBrowser.getState().tabs[0].pinnedUrl).toBeUndefined();

    updateTab(id, { url: "https://linear.app/inbox" });
    expect(useBrowser.getState().tabs[0].pinnedUrl).toBe("https://linear.app/inbox");

    // Later navigation does not overwrite pinnedUrl.
    updateTab(id, { url: "https://linear.app/issue/OTR-42" });
    expect(useBrowser.getState().tabs[0].pinnedUrl).toBe("https://linear.app/inbox");
  });

  it("inserts tabs opened from a pinned active tab at the start of unpinned tabs", async () => {
    const { openTab, pinTab, selectTab, panelTabs, useBrowser } = await import("./store");

    const p1 = openTab("https://one.example/");
    const p2 = openTab("https://two.example/");
    const u1 = openTab("https://three.example/");
    pinTab(p1);
    pinTab(p2);
    selectTab(p1);

    const opened = openTab("https://four.example/");
    expect(panelTabs(useBrowser.getState().tabs).map((t) => t.id)).toEqual([p1, p2, opened, u1]);
    expect(useBrowser.getState().activeId).toBe(opened);
  });

  it("persists pinned and pinnedUrl across reloads and stays backwards compatible with legacy tabs", async () => {
    const store1 = await import("./store");
    const a = store1.openTab("https://github.com/org/repo");
    const b = store1.openTab("https://news.ycombinator.com/");
    store1.pinTab(a);
    store1.updateTab(a, { url: "https://github.com/org/repo/pulls" });
    store1.selectTab(a);

    const raw = readSaved(storage.get("gmail:browser-tabs") ?? "{}");
    expect(raw.tabs[0]).toMatchObject({
      id: a,
      url: "https://github.com/org/repo/pulls",
      pinned: true,
      pinnedUrl: "https://github.com/org/repo",
    });
    expect(raw.tabs[0]).not.toHaveProperty("pendingNavigation");
    expect(raw.tabs[1]).not.toHaveProperty("pinned");
    expect(raw.tabs[1]).not.toHaveProperty("pinnedUrl");

    // Round-trip reload
    vi.resetModules();
    const store2 = await import("./store");
    const restored = store2.useBrowser.getState();
    expect(restored.activeId).toBe(a);
    expect(restored.tabs).toHaveLength(2);
    expect(restored.tabs[0]).toMatchObject({
      id: a,
      url: "https://github.com/org/repo/pulls",
      pinned: true,
      pinnedUrl: "https://github.com/org/repo",
    });
    expect(restored.tabs[1].id).toBe(b);
    expect(restored.tabs[1].pinned).toBeUndefined();

    // Legacy saved tabs without pinned / pinnedUrl
    storage.set(
      "gmail:browser-tabs",
      JSON.stringify({
        tabs: [{ id: "legacy-1", url: "https://example.com/", title: "Example", favicon: null }],
        activeId: "legacy-1",
      }),
    );
    vi.resetModules();
    const store3 = await import("./store");
    const legacy = store3.useBrowser.getState();
    expect(legacy.tabs).toEqual([
      {
        id: "legacy-1",
        url: "https://example.com/",
        title: "Example",
        favicon: null,
        loading: false,
      },
    ]);
  });

  it("resets a pinned tab back to its pinnedUrl with a live navigation signal", async () => {
    const { openTab, pinTab, updateTab, resetPinnedTab, useBrowser } = await import("./store");

    const id = openTab("https://docs.example.com/home");
    updateTab(id, { title: "Docs Home", favicon: "https://docs.example.com/favicon.ico" });
    pinTab(id);

    // No-op when already at pinnedUrl.
    resetPinnedTab(id);
    expect(useBrowser.getState().tabs[0].pendingNavigation).toBeUndefined();

    // Navigate away on the same host, then reset.
    updateTab(id, { url: "https://docs.example.com/api/v2" });
    resetPinnedTab(id);
    let tab = useBrowser.getState().tabs[0];
    expect(tab.url).toBe("https://docs.example.com/home");
    expect(tab.favicon).toBe("https://docs.example.com/favicon.ico");
    expect(tab.pendingNavigation).toEqual({ url: "https://docs.example.com/home", seq: 1 });

    // Navigate to a different host, then reset again -> increments seq and resets host metadata.
    updateTab(id, {
      url: "https://other.example.org/page",
      title: "Other",
      favicon: "https://other.example.org/favicon.ico",
    });
    resetPinnedTab(id);
    tab = useBrowser.getState().tabs[0];
    expect(tab.url).toBe("https://docs.example.com/home");
    expect(tab.title).toBe("docs.example.com");
    expect(tab.favicon).toBeNull();
    expect(tab.pendingNavigation).toEqual({ url: "https://docs.example.com/home", seq: 2 });

    // Unpinned tab is a no-op.
    const unpinnedId = openTab("https://unpinned.example/");
    resetPinnedTab(unpinnedId);
    expect(
      useBrowser.getState().tabs.find((t) => t.id === unpinnedId)?.pendingNavigation,
    ).toBeUndefined();
  });

  it("duplicates unpinned and pinned tabs into the expected position", async () => {
    const { openTab, pinTab, updateTab, duplicateTab, panelTabs, useBrowser } =
      await import("./store");

    const p1 = openTab("https://pinned-1.example/");
    const p2 = openTab("https://pinned-2.example/");
    const u1 = openTab("https://open-1.example/");
    const u2 = openTab("https://open-2.example/");
    updateTab(p1, { title: "Pinned One", favicon: "https://pinned-1.example/icon.png" });
    updateTab(u1, { title: "Open One", favicon: "https://open-1.example/icon.png" });
    pinTab(p1);
    pinTab(p2);

    // Duplicating a pinned tab creates an unpinned tab at the start of unpinned tabs.
    const dupFromPinned = duplicateTab(p1);
    expect(dupFromPinned).toBeTypeOf("string");
    let state = useBrowser.getState();
    expect(panelTabs(state.tabs).map((t) => t.id)).toEqual([p1, p2, dupFromPinned, u1, u2]);
    expect(state.activeId).toBe(dupFromPinned);
    const dupPinnedTab = state.tabs.find((t) => t.id === dupFromPinned)!;
    expect(dupPinnedTab).toMatchObject({
      url: "https://pinned-1.example/",
      title: "Pinned One",
      favicon: "https://pinned-1.example/icon.png",
      loading: false,
    });
    expect(dupPinnedTab.pinned).toBeUndefined();
    expect(dupPinnedTab.pinnedUrl).toBeUndefined();

    // Duplicating an unpinned tab inserts immediately after it.
    const dupFromUnpinned = duplicateTab(u1);
    expect(dupFromUnpinned).toBeTypeOf("string");
    state = useBrowser.getState();
    expect(panelTabs(state.tabs).map((t) => t.id)).toEqual([
      p1,
      p2,
      dupFromPinned,
      u1,
      dupFromUnpinned,
      u2,
    ]);
    expect(state.activeId).toBe(dupFromUnpinned);

    // Unknown id returns null.
    expect(duplicateTab("missing-id")).toBeNull();
  });

  it("reorders pinned and unpinned groups independently without corrupting chat tabs", async () => {
    const {
      openTab,
      pinTab,
      ensureChatPage,
      reorderGroupTabs,
      reorderTabs,
      pinnedBrowserTabs,
      unpinnedBrowserTabs,
      useBrowser,
    } = await import("./store");

    const p1 = openTab("https://p1.example/");
    const p2 = openTab("https://p2.example/");
    const p3 = openTab("https://p3.example/");
    const u1 = openTab("https://u1.example/");
    const u2 = openTab("https://u2.example/");
    ensureChatPage("chat-1", "t1", "https://agent.example/", "Agent");
    pinTab(p1);
    pinTab(p2);
    pinTab(p3);

    // Reorder pinned group only; foreign IDs ignored.
    reorderGroupTabs(true, [u2, p3, p1, p2]);
    let state = useBrowser.getState();
    expect(pinnedBrowserTabs(state.tabs).map((t) => t.id)).toEqual([p3, p1, p2]);
    expect(unpinnedBrowserTabs(state.tabs).map((t) => t.id)).toEqual([u1, u2]);
    expect(state.tabs.filter((t) => t.chatId)).toHaveLength(1);

    // Reorder unpinned group only.
    reorderGroupTabs(false, [p1, u2, u1]);
    state = useBrowser.getState();
    expect(pinnedBrowserTabs(state.tabs).map((t) => t.id)).toEqual([p3, p1, p2]);
    expect(unpinnedBrowserTabs(state.tabs).map((t) => t.id)).toEqual([u2, u1]);
    expect(state.tabs.filter((t) => t.chatId)).toHaveLength(1);

    // reorderTabs keeps pinned before unpinned and never drops or corrupts chat tabs.
    reorderTabs([u1, p2, p3, u2]);
    state = useBrowser.getState();
    expect(pinnedBrowserTabs(state.tabs).map((t) => t.id)).toEqual([p2, p3, p1]);
    expect(unpinnedBrowserTabs(state.tabs).map((t) => t.id)).toEqual([u1, u2]);
    expect(state.tabs.map((t) => t.id).slice(0, 5)).toEqual([p2, p3, p1, u1, u2]);
    expect(state.tabs.filter((t) => t.chatId)).toHaveLength(1);
  });

  it("leaves pinned tabs intact on closeTabOrLeavePinned while closing unpinned tabs", async () => {
    const { openTab, pinTab, selectTab, closeTabOrLeavePinned, useBrowser } =
      await import("./store");

    const p1 = openTab("https://p1.example/");
    const p2 = openTab("https://p2.example/");
    const u1 = openTab("https://u1.example/");
    pinTab(p1);
    pinTab(p2);

    // Active pinned tab -> moves selection to next tab without deleting the pin.
    selectTab(p1);
    closeTabOrLeavePinned(p1);
    expect(useBrowser.getState().tabs.map((t) => t.id)).toEqual([p1, p2, u1]);
    expect(useBrowser.getState().activeId).toBe(p2);

    // Non-active pinned tab -> keeps pin and preserves activeId.
    closeTabOrLeavePinned(p1);
    expect(useBrowser.getState().tabs.map((t) => t.id)).toEqual([p1, p2, u1]);
    expect(useBrowser.getState().activeId).toBe(p2);

    // Last pinned tab moves selection to first unpinned tab.
    closeTabOrLeavePinned(p2);
    expect(useBrowser.getState().activeId).toBe(u1);

    // Unpinned tab closes normally.
    closeTabOrLeavePinned(u1);
    expect(useBrowser.getState().tabs.map((t) => t.id)).toEqual([p1, p2]);
    expect(useBrowser.getState().activeId).toBe(p2);

    // Closing the last pinned tab when no next tab exists falls back to previous pinned tab.
    closeTabOrLeavePinned(p2);
    expect(useBrowser.getState().tabs.map((t) => t.id)).toEqual([p1, p2]);
    expect(useBrowser.getState().activeId).toBe(p1);
  });

  it("clears activeId when closeTabOrLeavePinned is called on the sole pinned tab", async () => {
    const { openTab, pinTab, selectTab, closeTabOrLeavePinned, useBrowser } =
      await import("./store");

    const p1 = openTab("https://solo.example/");
    pinTab(p1);
    selectTab(p1);

    closeTabOrLeavePinned(p1);
    expect(useBrowser.getState().tabs.map((t) => t.id)).toEqual([p1]);
    expect(useBrowser.getState().activeId).toBeNull();
  });

  it("keeps Chrome extension toolbar pins (state.pinned & setPinned) intact", async () => {
    const { setPinned, useBrowser } = await import("./store");

    setPinned("ext-1", true);
    setPinned("ext-2", true);
    expect(useBrowser.getState().pinned).toEqual(["ext-1", "ext-2"]);
    expect(JSON.parse(storage.get("gmail:browser-pinned") ?? "[]")).toEqual(["ext-1", "ext-2"]);

    setPinned("ext-1", false);
    expect(useBrowser.getState().pinned).toEqual(["ext-2"]);
    expect(JSON.parse(storage.get("gmail:browser-pinned") ?? "[]")).toEqual(["ext-2"]);
  });
});

describe("browser page lifetimes", () => {
  it("honors handback even when tab storage is full", async () => {
    const invoke = vi.fn(async () => {});
    vi.stubGlobal("desktopBridge", { shell: invoke });
    const { ensureChatPage, chatPageId, updateTab, giveBack } = await import("./store");
    const id = chatPageId("one", "page");
    ensureChatPage("one", "page", "https://example.test/", "Example");
    updateTab(id, { pageId: 12 });
    expect(invoke).toHaveBeenCalledWith("browser:owners", [[12, "one"]]);
    vi.stubGlobal("localStorage", {
      setItem: () => {
        throw new Error("Quota exceeded");
      },
    });
    giveBack(id);
    expect(invoke).toHaveBeenLastCalledWith("browser:owners", []);
  });

  it("retries an undelivered ownership change on the next tab update", async () => {
    const invoke = vi
      .fn()
      .mockRejectedValueOnce(new Error("host unavailable"))
      .mockResolvedValue(undefined);
    vi.stubGlobal("desktopBridge", { shell: invoke });
    const { ensureChatPage, chatPageId, updateTab } = await import("./store");
    const id = chatPageId("one", "page");
    ensureChatPage("one", "page", "https://example.test/", "Example");
    updateTab(id, { pageId: 12 });
    await new Promise((resolve) => setImmediate(resolve));
    updateTab(id, { loading: true });
    expect(invoke.mock.calls).toEqual([
      ["browser:owners", [[12, "one"]]],
      ["browser:owners", [[12, "one"]]],
    ]);
  });

  it("stops pending work on individual and bulk chat page closure exactly once", async () => {
    const { ensureChatPage, chatPageId, setTabWaiting, closeChatPage, closeChatPages } =
      await import("./store");
    const stop = [vi.fn(), vi.fn(), vi.fn()];
    for (const [index, chat] of ["one", "one", "two"].entries()) {
      const page = String(index);
      ensureChatPage(chat, page, "https://example.test/", "Example");
      setTabWaiting(chatPageId(chat, page), { text: "Waiting", onStop: stop[index] });
    }
    closeChatPage("one", "0");
    closeChatPages((id) => id === "one");
    closeChatPages((id) => id === "one");
    expect(stop.map((fn) => fn.mock.calls.length)).toEqual([1, 1, 0]);
  });
});
