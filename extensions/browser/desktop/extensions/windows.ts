import { BrowserWindow } from "electron";
import { host } from "../host.ts";
import { preparePage } from "../page.ts";
import { getBrowserSession } from "../session.ts";
import { absolute, type Call } from "./manifest.ts";
import { createTab, openTabIds, tabOf } from "./tabs.ts";

const populate = (info: unknown) => Boolean((info as { populate?: boolean })?.populate);

function windowOf(window: BrowserWindow, extensionId: string, includeTabs = false) {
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
    ...(includeTabs && main
      ? {
          tabs: openTabIds()
            .map((id) => tabOf(id, extensionId))
            .filter(Boolean),
        }
      : {}),
  };
}

const currentWindow: Call = (extension, [info]) => {
  const window = host().mainWindow();
  return window ? windowOf(window, extension.id, populate(info)) : undefined;
};

export const windowCalls: Record<string, Call> = {
  "windows.get": (extension, [windowId, info]) => {
    const window = BrowserWindow.fromId(windowId as number) ?? host().mainWindow();
    return window ? windowOf(window, extension.id, populate(info)) : undefined;
  },
  "windows.getCurrent": currentWindow,
  "windows.getLastFocused": currentWindow,
  "windows.getAll": (extension, [info]) => {
    const window = host().mainWindow();
    return window ? [windowOf(window, extension.id, populate(info))] : [];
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
      return windowOf(window, extension.id);
    }
    if (first) await createTab(absolute(extension.id, first));
    return owner ? windowOf(owner, extension.id, true) : undefined;
  },
  "windows.update": (extension, [windowId, info]) => {
    const window = BrowserWindow.fromId(windowId as number);
    if (window && (info as { focused?: boolean })?.focused) window.focus();
    return window ? windowOf(window, extension.id) : undefined;
  },
  "windows.remove": (_extension, [windowId]) => {
    const window = BrowserWindow.fromId(windowId as number);
    if (window && window !== host().mainWindow()) window.close();
  },
};
