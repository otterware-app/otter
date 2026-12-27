import { useEffect, useRef, useState } from "react";

import { hostOf } from "@otter/client/web-address";

import { browserCall, onBrowser } from "./bridge";
import { selectTab, updateTab, useBrowser, type BrowserTab } from "./store";
import { closeBrowserTab } from "./tab-actions";

export type PageView = HTMLElement & {
  getWebContentsId(): number;
  print(): Promise<void>;
  reload(): void;
  getZoomFactor(): number;
  setZoomFactor(factor: number): void;
  openDevTools(): void;
};

export type Webview = PageView & {
  loadURL(url: string): Promise<void>;
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
  stop(): void;
  findInPage(text: string, options?: { forward?: boolean; findNext?: boolean }): number;
  stopFindInPage(action: "clearSelection" | "keepSelection" | "activateSelection"): void;
};

type PageStatus = {
  setHistory: (history: { back: boolean; forward: boolean }) => void;
  setFailure: (message: string | null) => void;
  setCrashed: (crashed: boolean) => void;
};

export function watchWebview(
  view: Webview,
  tabId: string,
  { setHistory, setFailure, setCrashed }: PageStatus,
) {
  let pageId: number | undefined;
  // The page last shown: Chromium only reports a favicon that changed, so
  // the tab drops its icon only for another site's page.
  let shown = "";
  const sync = () => {
    if (pageId !== undefined) setHistory({ back: view.canGoBack(), forward: view.canGoForward() });
  };
  const on: Record<string, (event: Event & Record<string, unknown>) => void> = {
    "dom-ready": () => {
      const id = view.getWebContentsId();
      if (id !== pageId) {
        pageId = id;
        updateTab(tabId, { pageId });
      }
      sync();
    },
    "did-start-loading": () => {
      setFailure(null);
      setCrashed(false);
      updateTab(tabId, { loading: true });
    },
    "did-stop-loading": () => {
      updateTab(tabId, { loading: false });
      sync();
    },
    "did-navigate": (e) => {
      const url = e.url as string;
      const otherSite = hostOf(shown) !== hostOf(url);
      shown = url;
      updateTab(tabId, otherSite ? { url, title: hostOf(url), favicon: null } : { url });
      sync();
    },
    "did-navigate-in-page": (e) => {
      if (!e.isMainFrame) return;
      updateTab(tabId, { url: e.url as string });
      sync();
    },
    "page-title-updated": (e) => updateTab(tabId, { title: e.title as string }),
    "page-favicon-updated": (e) =>
      updateTab(tabId, { favicon: (e.favicons as string[])[0] ?? null }),
    "did-fail-load": (e) => {
      // -3 is a load given up for another (a click before the page finished).
      if (!e.isMainFrame || e.errorCode === -3) return;
      setFailure((e.errorDescription as string) || "The page couldn't load.");
    },
    "render-process-gone": () => {
      setCrashed(true);
      updateTab(tabId, { loading: false });
    },
  };
  for (const [name, listener] of Object.entries(on)) {
    view.addEventListener(name, listener as EventListener);
  }
  return () => {
    for (const [name, listener] of Object.entries(on)) {
      view.removeEventListener(name, listener as EventListener);
    }
    const current = useBrowser.getState().tabs.find((t) => t.id === tabId);
    if (current && current.pageId === pageId) {
      updateTab(tabId, {
        loading: false,
        pageId: undefined,
        control: undefined,
        working: undefined,
      });
    }
  };
}

export function useBrowserPage(tab: BrowserTab, active: boolean) {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const view = node as Webview | null;
  const pageId = tab.pageId ?? null;
  // Changing src on an attached webview would load the page twice.
  const pending = tab.pendingNavigation;
  const [initial, setInitial] = useState({ src: tab.url, seq: pending?.seq });
  if (!initial.src && pending && pending.seq !== initial.seq) {
    setInitial({ src: pending.url, seq: pending.seq });
  }
  const handledNavSeq = useRef(initial.seq);
  const [history, setHistory] = useState({ back: false, forward: false });
  const [failure, setFailure] = useState<string | null>(null);
  const [crashed, setCrashed] = useState(false);
  const [find, setFind] = useState<number | null>(null);
  useEffect(() => {
    if (view) return watchWebview(view, tab.id, { setHistory, setFailure, setCrashed });
  }, [view, tab.id]);
  useEffect(() => {
    if (active && pageId !== null) void browserCall("browser:activeTab", pageId).catch(() => {});
  }, [active, pageId]);
  useEffect(() => {
    if (pageId === null || !tab.requestId) return;
    void browserCall("browser:tabCreated", {
      requestId: tab.requestId,
      webContentsId: pageId,
    }).catch(() => {});
    updateTab(tab.id, { requestId: undefined });
  }, [pageId, tab.id, tab.requestId]);
  useEffect(() => {
    if (pageId === null) return;
    const offs = [
      onBrowser("browser:selectTab", ({ webContentsId }) => {
        if (webContentsId === pageId) selectTab(tab.id);
      }),
      onBrowser("browser:closeTab", ({ webContentsId }) => {
        if (webContentsId !== pageId) return;
        const open = useBrowser.getState().tabs.find((t) => t.id === tab.id);
        if (open) closeBrowserTab(open);
      }),
      onBrowser("browser:find", ({ webContentsId }) => {
        if (webContentsId === pageId) setFind((key) => (key ?? 0) + 1);
      }),
    ];
    return () => offs.forEach((off) => off());
  }, [pageId, tab.id]);

  useEffect(() => {
    if (!pending || pending.seq === initial.seq || pending.seq === handledNavSeq.current) return;
    if (!view || pageId === null) return;
    handledNavSeq.current = pending.seq;
    void view.loadURL(pending.url).catch(() => {});
  }, [pending, initial.seq, view, pageId]);

  function reloadSite() {
    const current = useBrowser.getState().tabs.find((t) => t.id === tab.id);
    if (view?.isConnected && current?.pageId === pageId && current.url === tab.url) view.reload();
  }
  return {
    getView: () => view,
    getAttachedView: view && pageId !== null ? () => view : null,
    setNode,
    pageId,
    src: initial.src,
    history,
    failure,
    crashed,
    find,
    openFind: () => setFind((key) => (key ?? 0) + 1),
    closeFind: () => setFind(null),
    reloadSite,
  };
}

export type BrowserPageState = ReturnType<typeof useBrowserPage>;
