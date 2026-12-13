import { BrowserWindow, webFrameMain, type WebContents, type WebFrameMain } from "electron";

import { getBrowserSession, isPageUrl, preparePage } from "../browser.ts";
import { host } from "../host.ts";
import { leavingTab, setThumbnailActiveTab, trackThumbnail } from "../thumbnails.ts";
import { emit } from "./events.ts";
import { absolute, urlMatches, type Call, type Manifest } from "./manifest.ts";

const tabs = new Map<number, { contents: WebContents; favicon: string | null }>();
export const tabContents = (id: number) => tabs.get(id)?.contents;
let activeTabId = -1;

/** A page can show its address to extensions that may read it (Chrome's rule). */
function seesPage(extensionId: string | null, tabId: number): boolean {
  if (!extensionId) return true;
  const manifest = getBrowserSession().extensions.getExtension(extensionId)?.manifest as
    | Manifest
    | undefined;
  if (!manifest) return false;
  const permissions = manifest.permissions ?? [];
  return (
    permissions.includes("tabs") ||
    (manifest.host_permissions ?? []).length > 0 ||
    (permissions.includes("activeTab") && tabId === activeTabId)
  );
}

export function tabOf(tabId: number, extensionId: string | null = null) {
  const entry = tabs.get(tabId);
  if (!entry || entry.contents.isDestroyed()) return null;
  const { contents, favicon } = entry;
  const window = host().mainWindow();
  const sees = seesPage(extensionId, tabId);
  return {
    id: tabId,
    index: [...tabs.keys()].indexOf(tabId),
    windowId: window?.id ?? -1,
    active: tabId === activeTabId,
    highlighted: tabId === activeTabId,
    selected: tabId === activeTabId,
    pinned: false,
    incognito: false,
    discarded: false,
    autoDiscardable: true,
    frozen: false,
    groupId: groupOf(tabId)?.id ?? -1,
    status: contents.isLoading() ? "loading" : "complete",
    audible: contents.isCurrentlyAudible(),
    mutedInfo: { muted: contents.isAudioMuted() },
    ...(sees
      ? { url: contents.getURL(), title: contents.getTitle(), favIconUrl: favicon ?? undefined }
      : {}),
  };
}

function windowOf(window: BrowserWindow, populate = false, extensionId: string | null = null) {
  const bounds = window.getBounds();
  const main = window === host().mainWindow();
  return {
    id: window.id,
    focused: window.isFocused(),
    top: bounds.y,
    left: bounds.x,
    width: bounds.width,
    height: bounds.height,
    incognito: false,
    alwaysOnTop: false,
    type: main ? "normal" : "popup",
    state: window.isFullScreen()
      ? "fullscreen"
      : window.isMinimized()
        ? "minimized"
        : window.isMaximized()
          ? "maximized"
          : "normal",
    ...(populate && main
      ? { tabs: [...tabs.keys()].map((id) => tabOf(id, extensionId)).filter(Boolean) }
      : {}),
  };
}

/** The open tabs, in their order. */
export const openTabIds = (): number[] =>
  [...tabs].filter(([, tab]) => !tab.contents.isDestroyed()).map(([id]) => id);

export const currentTabId = (): number => activeTabId;

export function trackBrowserTab(contents: WebContents, onClosed: (id: number) => void): void {
  if (tabs.get(contents.id)?.contents === contents) return;
  const tabId = contents.id;
  trackThumbnail(contents);
  tabs.set(tabId, { contents, favicon: null });
  const updated = (change: Record<string, unknown>) =>
    emit((ext) => {
      const tab = tabOf(tabId, ext);
      const visible = Object.fromEntries(
        Object.entries(change).filter(([field]) => tab && Object.hasOwn(tab, field)),
      );
      return ["tabs.onUpdated", [tabId, visible, tab]];
    });
  contents.on("did-start-loading", () => updated({ status: "loading" }));
  contents.on("did-stop-loading", () => updated({ status: "complete" }));
  contents.on("did-navigate", (_event, url) => updated({ url }));
  contents.on("did-navigate-in-page", (_event, url, isMainFrame) => {
    if (isMainFrame) updated({ url });
  });
  contents.on("page-title-updated", (_event, title) => updated({ title }));
  const navigation = (name: string, frame: WebFrameMain | null | undefined, extra = {}) => {
    if (!frame) return;
    emit(() => [
      `webNavigation.${name}`,
      [
        {
          tabId,
          frameId: frameIdOf(contents, frame),
          parentFrameId: frame.parent ? frameIdOf(contents, frame.parent) : -1,
          url: frame.url,
          processId: frame.processId,
          timeStamp: Date.now(),
          ...extra,
        },
      ],
    ]);
  };
  contents.on("did-start-navigation", (details) => {
    if (!details.isSameDocument)
      navigation("onBeforeNavigate", details.frame, { url: details.url });
  });
  contents.on(
    "did-frame-navigate",
    (_event, url, _code, _status, isMainFrame, processId, routingId) =>
      navigation("onCommitted", frameOf(processId, routingId), {
        url,
        transitionType: isMainFrame ? "link" : "auto_subframe",
        transitionQualifiers: [],
      }),
  );
  contents.on("dom-ready", () => navigation("onDOMContentLoaded", contents.mainFrame));
  contents.on("did-frame-finish-load", (_event, _isMainFrame, processId, routingId) =>
    navigation("onCompleted", frameOf(processId, routingId)),
  );
  contents.on(
    "did-fail-load",
    (_event, code, description, url, _isMainFrame, processId, routingId) => {
      if (code !== -3) {
        navigation("onErrorOccurred", frameOf(processId, routingId), { url, error: description });
      }
    },
  );
  contents.on("did-navigate-in-page", (_event, url, isMainFrame, processId, routingId) => {
    const fragment = URL.parse(url)?.hash !== "";
    navigation(
      fragment ? "onReferenceFragmentUpdated" : "onHistoryStateUpdated",
      isMainFrame ? contents.mainFrame : frameOf(processId, routingId),
      { url, transitionType: "link", transitionQualifiers: [] },
    );
  });
  contents.on("page-favicon-updated", (_event, favicons) => {
    const entry = tabs.get(tabId);
    if (entry) entry.favicon = favicons[0] ?? null;
    updated({ favIconUrl: favicons[0] });
  });
  contents.once("destroyed", () => {
    const group = groupOf(tabId);
    group?.tabIds.delete(tabId);
    if (group?.tabIds.size === 0) {
      groups.delete(group.id);
      emit(() => ["tabGroups.onRemoved", [groupInfo(group)]]);
    }
    tabs.delete(tabId);
    if (activeTabId === tabId) activeTabId = -1;
    emit(() => [
      "tabs.onRemoved",
      [tabId, { windowId: host().mainWindow()?.id ?? -1, isWindowClosing: false }],
    ]);
    onClosed(tabId);
  });
  emit((ext) => ["tabs.onCreated", [tabOf(tabId, ext)]]);
}

function frameIdOf(contents: WebContents, frame: WebFrameMain): number {
  return frame === contents.mainFrame ? 0 : frame.frameTreeNodeId;
}

function frameOf(processId: number, routingId: number): WebFrameMain | undefined {
  return webFrameMain.fromId(processId, routingId) ?? undefined;
}

function frameInfo(contents: WebContents, frame: WebFrameMain) {
  return {
    frameId: frameIdOf(contents, frame),
    parentFrameId: frame.parent ? frameIdOf(contents, frame.parent) : -1,
    url: frame.url,
    processId: frame.processId,
    errorOccurred: false,
  };
}

export function activateTab(tabId: number): boolean {
  if (!tabs.has(tabId) || tabId === activeTabId) return false;
  if (activeTabId >= 0) leavingTab(activeTabId);
  activeTabId = tabId;
  setThumbnailActiveTab(tabId);
  emit(() => ["tabs.onActivated", [{ tabId, windowId: host().mainWindow()?.id ?? -1 }]]);
  return true;
}

const creating = new Map<string, (tabId: number | null) => void>();

/** A new tab, by the panel: its page's id once the page is there (the panel says which). */
export function createTab(url: string, active = true, chatId?: string): Promise<number | null> {
  if (!isPageUrl(url)) return Promise.resolve(null);
  const requestId = crypto.randomUUID();
  return new Promise((resolve) => {
    const finish = (tabId: number | null) => {
      clearTimeout(timer);
      creating.delete(requestId);
      resolve(tabId);
    };
    const timer = setTimeout(() => finish(null), 10_000);
    creating.set(requestId, finish);
    try {
      host().broadcast("browser:openTab", {
        url,
        background: !active,
        requestId,
        ...(chatId && { chatId }),
      });
    } catch (error) {
      clearTimeout(timer);
      creating.delete(requestId);
      throw error;
    }
  });
}

export function tabCreated(requestId: string, id: number) {
  creating.get(requestId)?.(id);
}

/**
 * chrome.tabGroups: groups kept for extensions (Playwright's gathers its tabs in one), each with
 * its tabs; the panel doesn't draw them.
 */
type TabGroup = {
  id: number;
  title: string;
  color: string;
  collapsed: boolean;
  tabIds: Set<number>;
};
const groups = new Map<number, TabGroup>();
let lastGroupId = 0;
const GROUP_COLORS = ["grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange"];

function groupOf(tabId: number): TabGroup | undefined {
  for (const group of groups.values()) if (group.tabIds.has(tabId)) return group;
  return undefined;
}

function groupInfo({ id, title, color, collapsed }: TabGroup) {
  return { id, title, color, collapsed, windowId: host().mainWindow()?.id ?? -1 };
}

function ungroupTab(tabId: number): void {
  const group = groupOf(tabId);
  if (!group) return;
  group.tabIds.delete(tabId);
  emit((ext) => ["tabs.onUpdated", [tabId, { groupId: -1 }, tabOf(tabId, ext)]]);
  if (group.tabIds.size === 0) {
    groups.delete(group.id);
    emit(() => ["tabGroups.onRemoved", [groupInfo(group)]]);
  }
}

const tabIdOf = (value: unknown) => (typeof value === "number" ? value : activeTabId);

function matches(tab: NonNullable<ReturnType<typeof tabOf>>, query: Record<string, unknown>) {
  const mainId = host().mainWindow()?.id;
  if (query.active !== undefined && tab.active !== query.active) return false;
  if (query.highlighted !== undefined && tab.highlighted !== query.highlighted) return false;
  if ((query.currentWindow || query.lastFocusedWindow) && tab.windowId !== mainId) return false;
  if (typeof query.windowId === "number" && query.windowId >= 0 && tab.windowId !== query.windowId)
    return false;
  if (typeof query.status === "string" && tab.status !== query.status) return false;
  if (typeof query.title === "string" && tab.title !== query.title) return false;
  if (query.audible !== undefined && tab.audible !== query.audible) return false;
  if (query.url !== undefined) {
    const patterns = (Array.isArray(query.url) ? query.url : [query.url]) as string[];
    if (!tab.url || !patterns.some((pattern) => urlMatches(pattern, tab.url!))) return false;
  }
  return true;
}

export const tabCalls: Record<string, Call> = {
  "tabs.get": (extension, [tabId]) => tabOf(tabIdOf(tabId), extension.id),
  "tabs.getCurrent": (extension, _args, sender) =>
    sender && tabs.has(sender.id) ? tabOf(sender.id, extension.id) : undefined,
  "tabs.query": (extension, [query]) =>
    [...tabs.keys()]
      .map((tabId) => tabOf(tabId, extension.id))
      .filter((tab): tab is NonNullable<typeof tab> => tab !== null)
      .filter((tab) => matches(tab, (query ?? {}) as Record<string, unknown>)),
  "tabs.create": async (extension, [properties]) => {
    const { url = "about:blank", active = true } = (properties ?? {}) as {
      url?: string;
      active?: boolean;
    };
    const tabId = await createTab(absolute(extension.id, url), active);
    return tabId === null ? undefined : tabOf(tabId, extension.id);
  },
  "tabs.update": async (extension, args) => {
    const [first, second] = args;
    const tabId = typeof first === "number" ? first : activeTabId;
    const properties = ((typeof first === "number" ? second : first) ?? {}) as {
      url?: string;
      active?: boolean;
      muted?: boolean;
    };
    const contents = tabs.get(tabId)?.contents;
    if (!contents) return undefined;
    if (properties.url)
      await contents.loadURL(absolute(extension.id, properties.url)).catch(() => {});
    if (properties.muted !== undefined) contents.setAudioMuted(properties.muted);
    if (properties.active) host().broadcast("browser:selectTab", { webContentsId: tabId });
    return tabOf(tabId, extension.id);
  },
  "tabs.remove": (_extension, [ids]) => {
    for (const tabId of Array.isArray(ids) ? ids : [ids]) {
      if (tabs.has(tabId as number)) host().broadcast("browser:closeTab", { webContentsId: tabId });
    }
  },
  "tabs.goBack": (_extension, [tabId]) =>
    tabs.get(tabIdOf(tabId))?.contents.navigationHistory.goBack(),
  "tabs.goForward": (_extension, [tabId]) =>
    tabs.get(tabIdOf(tabId))?.contents.navigationHistory.goForward(),

  "windows.get": (extension, [windowId, info]) => {
    const window = BrowserWindow.fromId(windowId as number) ?? host().mainWindow();
    return window
      ? windowOf(window, Boolean((info as { populate?: boolean })?.populate), extension.id)
      : undefined;
  },
  "windows.getCurrent": (extension, [info]) => {
    const window = host().mainWindow();
    return window
      ? windowOf(window, Boolean((info as { populate?: boolean })?.populate), extension.id)
      : undefined;
  },
  "windows.getLastFocused": (extension, [info]) => {
    const window = host().mainWindow();
    return window
      ? windowOf(window, Boolean((info as { populate?: boolean })?.populate), extension.id)
      : undefined;
  },
  "windows.getAll": (extension, [info]) => {
    const window = host().mainWindow();
    return window
      ? [windowOf(window, Boolean((info as { populate?: boolean })?.populate), extension.id)]
      : [];
  },
  "windows.create": async (extension, [data]) => {
    const { url, type, width, height, focused } = (data ?? {}) as {
      url?: string | string[];
      type?: string;
      width?: number;
      height?: number;
      focused?: boolean;
    };
    const first = Array.isArray(url) ? url[0] : url;
    const owner = host().mainWindow();
    if ((type === "popup" || type === "panel") && first && owner) {
      const window = new BrowserWindow({
        width: width ?? 420,
        height: height ?? 640,
        show: focused !== false,
        webPreferences: {
          session: getBrowserSession(),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      preparePage(owner, window.webContents);
      void window.loadURL(absolute(extension.id, first)).catch(() => {
        if (!window.isDestroyed()) window.close();
      });
      return windowOf(window, false, extension.id);
    }
    if (first) await createTab(absolute(extension.id, first));
    return owner ? windowOf(owner, true, extension.id) : undefined;
  },
  "windows.update": (extension, [windowId, info]) => {
    const window = BrowserWindow.fromId(windowId as number);
    if (window && (info as { focused?: boolean })?.focused) window.focus();
    return window ? windowOf(window, false, extension.id) : undefined;
  },
  "windows.remove": (_extension, [windowId]) => {
    const window = BrowserWindow.fromId(windowId as number);
    if (window && window !== host().mainWindow()) window.close();
  },

  "tabs.group": (_extension, [options]) => {
    const { tabIds, groupId } = (options ?? {}) as { tabIds?: unknown; groupId?: unknown };
    const ids = (Array.isArray(tabIds) ? tabIds : [tabIds]).filter(
      (id): id is number => typeof id === "number" && tabs.has(id),
    );
    if (ids.length === 0) throw new Error("No tabs to group.");
    let group = typeof groupId === "number" ? groups.get(groupId) : undefined;
    if (typeof groupId === "number" && !group) throw new Error(`No group with id: ${groupId}.`);
    if (!group) {
      const id = ++lastGroupId;
      group = {
        id,
        title: "",
        color: GROUP_COLORS[id % GROUP_COLORS.length]!,
        collapsed: false,
        tabIds: new Set(),
      };
      groups.set(id, group);
      emit(() => ["tabGroups.onCreated", [groupInfo(group!)]]);
    }
    for (const id of ids) {
      if (group.tabIds.has(id)) continue;
      ungroupTab(id);
      group.tabIds.add(id);
      emit((ext) => ["tabs.onUpdated", [id, { groupId: group!.id }, tabOf(id, ext)]]);
    }
    return group.id;
  },
  "tabs.ungroup": (_extension, [tabIds]) => {
    for (const id of Array.isArray(tabIds) ? tabIds : [tabIds]) {
      if (typeof id === "number") ungroupTab(id);
    }
  },
  "tabGroups.get": (_extension, [groupId]) => {
    const group = groups.get(Number(groupId));
    if (!group) throw new Error(`No group with id: ${String(groupId)}.`);
    return groupInfo(group);
  },
  "tabGroups.query": (_extension, [query]) => {
    const q = (query ?? {}) as Record<string, unknown>;
    return [...groups.values()]
      .map(groupInfo)
      .filter((g) =>
        Object.entries(q).every(([key, value]) =>
          key === "windowId" ? true : (g as Record<string, unknown>)[key] === value,
        ),
      );
  },
  "tabGroups.update": (_extension, [groupId, properties]) => {
    const group = groups.get(Number(groupId));
    if (!group) throw new Error(`No group with id: ${String(groupId)}.`);
    const { title, color, collapsed } = (properties ?? {}) as Partial<TabGroup>;
    if (typeof title === "string") group.title = title;
    if (typeof color === "string" && GROUP_COLORS.includes(color)) group.color = color;
    if (typeof collapsed === "boolean") group.collapsed = collapsed;
    emit(() => ["tabGroups.onUpdated", [groupInfo(group)]]);
    return groupInfo(group);
  },
  "tabGroups.move": (_extension, [groupId]) => {
    const group = groups.get(Number(groupId));
    if (!group) throw new Error(`No group with id: ${String(groupId)}.`);
    return groupInfo(group);
  },

  "webNavigation.getAllFrames": (_extension, [details]) => {
    const contents = tabs.get((details as { tabId?: number })?.tabId ?? -1)?.contents;
    return contents
      ? contents.mainFrame.framesInSubtree.map((frame) => frameInfo(contents, frame))
      : null;
  },
  "webNavigation.getFrame": (_extension, [details]) => {
    const { tabId, frameId } = (details ?? {}) as { tabId?: number; frameId?: number };
    const contents = tabs.get(tabId ?? -1)?.contents;
    const frame = contents?.mainFrame.framesInSubtree.find(
      (each) => frameIdOf(contents, each) === frameId,
    );
    return contents && frame ? frameInfo(contents, frame) : null;
  },

  "tabs.captureVisibleTab": async (_extension, args) => {
    const options = (args.find((arg) => typeof arg === "object" && arg !== null) ?? {}) as {
      format?: string;
      quality?: number;
    };
    const contents = tabs.get(activeTabId)?.contents;
    if (!contents) throw new Error("No tab is showing.");
    const image = await contents.capturePage();
    return options.format === "jpeg"
      ? `data:image/jpeg;base64,${image.toJPEG(options.quality ?? 92).toString("base64")}`
      : image.toDataURL();
  },
};
