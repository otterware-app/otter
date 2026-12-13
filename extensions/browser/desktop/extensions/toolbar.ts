import * as path from "node:path";
import { BrowserWindow, nativeImage, nativeTheme, type Extension, type Rectangle } from "electron";

import { preparePage } from "../page.ts";
import { getBrowserSession } from "../session.ts";
import { host } from "../host.ts";
import { deliver } from "./events.ts";
import { manifestOf, absolute, optionsUrlOf, iconFile, type Call } from "./manifest.ts";
import { currentTabId, tabOf } from "./tabs.ts";

type ActionDetails = {
  title?: string;
  icon?: string;
  popup?: string;
  badgeText?: string;
  badgeBackgroundColor?: string;
  badgeTextColor?: string;
  enabled?: boolean;
};

const actions = new Map<string, { all: ActionDetails; tabs: Map<number, ActionDetails> }>();

function actionState(extensionId: string) {
  const state = actions.get(extensionId) ?? { all: {}, tabs: new Map() };
  actions.set(extensionId, state);
  return state;
}

const iconDataUrlCache = new Map<string, string | null>();

function iconDataUrl(extension: Extension, file: string | undefined): string | null {
  if (!file) return null;
  const key = `${extension.id}\0${extension.version}\0${file}`;
  if (iconDataUrlCache.has(key)) return iconDataUrlCache.get(key) ?? null;
  const image = nativeImage.createFromPath(path.join(extension.path, file.replace(/^\//, "")));
  const result = image.isEmpty() ? null : image.toDataURL();
  iconDataUrlCache.set(key, result);
  return result;
}

function resolvedAction(extension: Extension, tabId = currentTabId()) {
  const manifest = manifestOf(extension);
  const state = actionState(extension.id);
  const changed = { ...state.all, ...state.tabs.get(tabId) };
  return {
    title: changed.title ?? manifest.action?.default_title ?? extension.name,
    icon:
      changed.icon ??
      iconDataUrl(extension, iconFile(manifest.action?.default_icon ?? manifest.icons, 32)),
    popup: changed.popup ?? manifest.action?.default_popup ?? "",
    badgeText: changed.badgeText ?? "",
    badgeBackgroundColor: changed.badgeBackgroundColor ?? "#5f6368",
    badgeTextColor: changed.badgeTextColor ?? "#ffffff",
    enabled: changed.enabled ?? true,
  };
}

function cssColor(color: unknown): string | undefined {
  if (typeof color === "string") return color;
  if (Array.isArray(color) && color.length >= 3) {
    const [r, g, b, a = 255] = color as number[];
    return `rgba(${r}, ${g}, ${b}, ${a / 255})`;
  }
  return undefined;
}

function iconFromDetails(extension: Extension, details: Record<string, unknown>): string | null {
  const imageData = details.imageData as
    | Record<string, { width: number; height: number; data: number[] }>
    | undefined;
  if (imageData) {
    const sets = Object.values(imageData).toSorted((a, b) => b.width - a.width);
    const largest = sets[0];
    if (!largest) return null;
    const bgra = Buffer.alloc(largest.data.length);
    for (let i = 0; i < largest.data.length; i += 4) {
      bgra[i] = largest.data[i + 2]!;
      bgra[i + 1] = largest.data[i + 1]!;
      bgra[i + 2] = largest.data[i]!;
      bgra[i + 3] = largest.data[i + 3]!;
    }
    const image = nativeImage.createFromBitmap(bgra, {
      width: largest.width,
      height: largest.height,
    });
    return image.isEmpty() ? null : image.toDataURL();
  }
  const file = iconFile(details.path as string | { [size: number]: string } | undefined, 32);
  return iconDataUrl(extension, file);
}

let changedTimer: NodeJS.Timeout | null = null;
export function actionsChanged(): void {
  if (changedTimer) return;
  changedTimer = setTimeout(() => {
    changedTimer = null;
    host().broadcast("browser:extensionActionsChanged");
  }, 30);
}

export type ExtensionAction = {
  id: string;
  name: string;
  title: string;
  icon: string | null;
  badgeText: string;
  badgeBackgroundColor: string;
  badgeTextColor: string;
  hasPopup: boolean;
  enabled: boolean;
  optionsUrl: string | null;
};

export function extensionActions(): ExtensionAction[] {
  return getBrowserSession()
    .extensions.getAllExtensions()
    .map((extension) => {
      const action = resolvedAction(extension);
      return {
        id: extension.id,
        name: extension.name,
        title: action.title,
        icon: action.icon,
        badgeText: action.badgeText,
        badgeBackgroundColor: action.badgeBackgroundColor,
        badgeTextColor: action.badgeTextColor,
        hasPopup: Boolean(action.popup),
        enabled: action.enabled,
        optionsUrl: optionsUrlOf(extension.id, manifestOf(extension)),
      };
    })
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

export function runAction(extensionId: string, anchor: Rectangle): void {
  const extension = getBrowserSession().extensions.getExtension(extensionId);
  if (!extension) return;
  const action = resolvedAction(extension);
  if (!action.enabled) return;
  if (action.popup) {
    openPopup(extension, action.popup, anchor);
    return;
  }
  const tab = tabOf(currentTabId(), extensionId);
  if (tab) void deliver(extensionId, "action.onClicked", [tab]);
}

let popup: { window: BrowserWindow; id: string } | null = null;
export function clearTabActions(tabId: number) {
  for (const state of actions.values()) state.tabs.delete(tabId);
  actionsChanged();
}
export function clearActions(id: string) {
  actions.delete(id);
  for (const key of iconDataUrlCache.keys())
    if (key.startsWith(id + "\0")) iconDataUrlCache.delete(key);
  if (popup?.id === id) {
    const { window } = popup;
    popup = null;
    try {
      if (!window.isDestroyed()) window.close();
    } catch (error) {
      host().logger.warn("extensions", "Couldn't close an extension popup", {
        extensionId: id,
        error: String(error),
      });
    }
  }
}
let lastAnchor: Rectangle | null = null;

function openPopup(extension: Extension, page: string, anchor: Rectangle): void {
  const owner = host().mainWindow();
  if (!owner) return;
  popup?.window.close();
  lastAnchor = anchor;
  const content = owner.getContentBounds();
  const right = content.x + anchor.x + anchor.width;
  const top = content.y + anchor.y + anchor.height + 4;
  const window = new BrowserWindow({
    parent: owner,
    show: false,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: true,
    roundedCorners: true,
    // Starts small, as Chrome's do, so the page's own size shows through.
    x: right - 25,
    y: top,
    width: 25,
    height: 25,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#202020" : "#ffffff",
    webPreferences: {
      session: getBrowserSession(),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      enablePreferredSizeMode: true,
    },
  });
  popup = { id: extension.id, window };
  let showTimer: ReturnType<typeof setTimeout> | undefined;
  // Chrome's bounds for a popup: 25×25 to 800×600, right-aligned to its button.
  const place = (width: number, height: number) => {
    const w = Math.min(800, Math.max(25, Math.ceil(width)));
    const h = Math.min(600, Math.max(25, Math.ceil(height)));
    window.setBounds({ x: Math.max(content.x, right - w), y: top, width: w, height: h });
    if (!window.isVisible()) window.show();
  };
  window.webContents.on("preferred-size-changed", (_event, size) => {
    if (popup?.window === window && !window.isDestroyed()) place(size.width, size.height);
  });
  window.webContents.once("did-finish-load", () => {
    showTimer = setTimeout(() => {
      if (popup?.window === window && !window.isDestroyed() && !window.isVisible()) window.show();
    }, 200);
  });
  window.on("blur", () => {
    if (!window.isDestroyed()) window.close();
  });
  window.on("closed", () => {
    clearTimeout(showTimer);
    if (popup?.window === window) popup = null;
  });
  preparePage(owner, window.webContents);
  void window.loadURL(absolute(extension.id, page)).catch(() => {
    if (!window.isDestroyed()) window.close();
  });
}

function setAction(
  key: keyof ActionDetails,
  value: (details: Record<string, unknown>, extension: Extension) => unknown,
): Call {
  return (extension, [details]) => {
    const record = (details ?? {}) as Record<string, unknown>;
    const state = actionState(extension.id);
    const target =
      typeof record.tabId === "number"
        ? (state.tabs.get(record.tabId) ??
          (state.tabs.set(record.tabId, {}), state.tabs.get(record.tabId)!))
        : state.all;
    (target as Record<string, unknown>)[key] = value(record, extension);
    actionsChanged();
  };
}

function getAction(key: keyof ReturnType<typeof resolvedAction>): Call {
  return (extension, [details]) => {
    const tabId = (details as { tabId?: number } | undefined)?.tabId;
    return resolvedAction(extension, tabId ?? -1)[key];
  };
}

export const actionCalls: Record<string, Call> = {
  "action.setTitle": setAction("title", (d) => d.title),
  "action.getTitle": getAction("title"),
  "action.setIcon": setAction("icon", (d, extension) => iconFromDetails(extension, d)),
  "action.setPopup": setAction("popup", (d) => d.popup),
  "action.getPopup": (extension, [details]) => {
    const popupPage = resolvedAction(extension, (details as { tabId?: number })?.tabId ?? -1).popup;
    return popupPage ? absolute(extension.id, popupPage) : "";
  },
  "action.setBadgeText": setAction("badgeText", (d) => d.text ?? ""),
  "action.getBadgeText": getAction("badgeText"),
  "action.setBadgeBackgroundColor": setAction("badgeBackgroundColor", (d) => cssColor(d.color)),
  "action.getBadgeBackgroundColor": getAction("badgeBackgroundColor"),
  "action.setBadgeTextColor": setAction("badgeTextColor", (d) => cssColor(d.color)),
  "action.getBadgeTextColor": getAction("badgeTextColor"),
  "action.enable": (extension, [tabId]) =>
    setAction("enabled", () => true)(extension, [{ tabId }], null),
  "action.disable": (extension, [tabId]) =>
    setAction("enabled", () => false)(extension, [{ tabId }], null),
  "action.isEnabled": (extension, [tabId]) =>
    resolvedAction(extension, typeof tabId === "number" ? tabId : -1).enabled,
  "action.openPopup": (extension) => {
    const page = resolvedAction(extension).popup;
    if (page && lastAnchor) openPopup(extension, page, lastAnchor);
    else if (page) host().broadcast("browser:openExtensionPopup", { id: extension.id });
  },
  "action.getUserSettings": () => ({ isOnToolbar: true }),
};
