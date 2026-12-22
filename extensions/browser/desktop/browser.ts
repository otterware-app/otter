import {
  BrowserWindow,
  app,
  clipboard,
  ClipboardItem,
  dialog,
  shell,
  webContents,
  type Session,
  type WebContents,
} from "electron";
import { installChromeWebStore, updateExtensions } from "electron-chrome-web-store";

import { setupAgentBrowser } from "./agent.ts";
import { setupDiagnostics } from "./diagnostics.ts";
import { setupDownloads } from "./downloads.ts";
import { setupExtensions, trackTab } from "./extensions.ts";
import { reachOf } from "./extensions/catalog.ts";
import { setupHistory, trackHistory } from "./history.ts";
import { host, setBrowserHost, type BrowserHost } from "./host.ts";
import { handleBrowser } from "./ipc.ts";
import { isPageUrl } from "./navigation-policy.ts";
import { preparePage } from "./page.ts";
import { checkPermission, requestPermission, setupPermissionPrompts } from "./permissions.ts";
import { BROWSER_PARTITION, getBrowserSession } from "./session.ts";
import { setupThumbnails } from "./thumbnails.ts";

let webStoreStarted = false;
let webStoreTimer: ReturnType<typeof setTimeout> | null = null;

function ensureWebStore(ses: Session): void {
  if (webStoreStarted) return;
  webStoreStarted = true;
  if (webStoreTimer) {
    clearTimeout(webStoreTimer);
    webStoreTimer = null;
  }
  // The library's own updater leaves its update check's rejection unhandled.
  installChromeWebStore({ session: ses, beforeInstall: confirmInstall, autoUpdate: false }).then(
    () => {
      keepExtensionsUpdated(ses);
      app.on("browser-window-focus", () => keepExtensionsUpdated(ses));
      setInterval(() => keepExtensionsUpdated(ses), 60 * 60_000).unref();
    },
    (error: unknown) =>
      host().logger.error("browser", "Chrome Web Store setup failed", { error: String(error) }),
  );
}

/** `preloadPath`: the built `@otter/extension-browser/preload/extensions`, beside the app's main. */
export function setupBrowser(browserHost: BrowserHost, preloadPath: string): void {
  setBrowserHost(browserHost);
  // Electron's own user agent stays, less its Electron/x: Google's sign-in gives
  // agents that name Electron a lite page that never offers your passkeys (as
  // 1Password's) until you ask. A whole new string drops the client hints
  // Chromium sends with it, and Google's sign-in turns that mismatch away.
  const ses = getBrowserSession();
  ses.setUserAgent(ses.getUserAgent().replace(/ Electron\/\S+/, ""));
  setupDiagnostics(ses);
  ses.setPermissionRequestHandler((page, permission, callback, details) => {
    if (permission === "openExternal" && "externalURL" in details && details.externalURL) {
      void openOutside(page, details.externalURL);
      callback(false);
      return;
    }
    const origin = URL.parse(details.requestingUrl ?? "")?.origin ?? "";
    void requestPermission(page, origin, permission, details as { mediaTypes?: string[] }).then(
      callback,
      () => callback(false),
    );
  });
  ses.setPermissionCheckHandler((_page, permission, origin, details) =>
    checkPermission(origin, permission, details.mediaType),
  );
  // Sharing a screen or window (a video call's): macOS's own picker chooses what.
  ses.setDisplayMediaRequestHandler((_request, callback) => callback({}), {
    useSystemPicker: true,
  });
  setupPermissionPrompts();
  setupThumbnails();
  setupAgentBrowser();
  setupDownloads(ses);
  setupHistory();
  handleBrowser("browser:screenshot", async (_event, webContentsId: unknown) => {
    const page = typeof webContentsId === "number" ? webContents.fromId(webContentsId) : undefined;
    if (!page || page.session !== ses) return false;
    const png = (await page.capturePage()).toPNG();
    await clipboard.write([
      new ClipboardItem({ "image/png": new Blob([new Uint8Array(png)], { type: "image/png" }) }),
    ]);
    return true;
  });
  ses.extensions.on("extension-loaded", () => host().broadcast("browser:extensionsChanged"));
  ses.extensions.on("extension-unloaded", () => host().broadcast("browser:extensionsChanged"));
  // Before any extension loads, so each worker and page gets its chrome.action.
  setupExtensions(preloadPath);
  // Defer Chrome Web Store & extension worker startup until after initial app launch settles,
  // or immediately when the first browser webview attaches.
  webStoreTimer = setTimeout(() => ensureWebStore(ses), 1_500);
  webStoreTimer.unref();
}

const EXTENSION_UPDATE_INTERVAL_MS = 3 * 60 * 60_000;
let lastExtensionUpdate = 0;

export function keepExtensionsUpdated(ses: Session): void {
  if (Date.now() - lastExtensionUpdate < EXTENSION_UPDATE_INTERVAL_MS) return;
  lastExtensionUpdate = Date.now();
  updateExtensions(ses).catch((error: unknown) => {
    // Undici's fetch rejects with this when the network does: offline, a connect timeout.
    if (error instanceof TypeError && error.message === "fetch failed") {
      host().logger.warn("browser", "Couldn't check for extension updates", {
        error: String(error.cause ?? error),
      });
    } else {
      host().logger.error("browser", "Extension update failed", error);
    }
  });
}

async function openOutside(page: WebContents, url: string): Promise<void> {
  if (host().openInApp?.(url)) return;
  const appName = app.getApplicationNameForProtocol(url);
  if (!appName) return;
  const window = BrowserWindow.fromWebContents(page.hostWebContents ?? page);
  const options = {
    type: "question" as const,
    message: `Open ${appName}?`,
    detail: `${URL.parse(page.getURL())?.host || "This page"} wants to open this link in ${appName}.`,
    buttons: [`Open ${appName}`, "Cancel"],
    defaultId: 0,
    cancelId: 1,
  };
  const { response } = window
    ? await dialog.showMessageBox(window, options)
    : await dialog.showMessageBox(options);
  if (response === 0) await shell.openExternal(url);
}

async function confirmInstall(details: {
  localizedName: string;
  manifest: Parameters<typeof reachOf>[0];
  icon: Electron.NativeImage;
  browserWindow?: BrowserWindow;
}): Promise<{ action: "allow" | "deny" }> {
  const window = details.browserWindow ?? BrowserWindow.getFocusedWindow();
  const options = {
    message: `Add “${details.localizedName}”?`,
    detail: reachOf(details.manifest),
    icon: details.icon.isEmpty() ? undefined : details.icon,
    buttons: ["Add Extension", "Cancel"],
    defaultId: 0,
    cancelId: 1,
  };
  const { response } = window
    ? await dialog.showMessageBox(window, options)
    : await dialog.showMessageBox(options);
  host().logger.info("browser", "Extension install", {
    name: details.localizedName,
    allowed: response === 0,
  });
  return { action: response === 0 ? "allow" : "deny" };
}

/** Lets `win` host browser tabs: only in the browser's session, with nothing of the app's in them. */
export function attachBrowser(win: BrowserWindow): void {
  win.webContents.on("will-attach-webview", (event, prefs, params) => {
    if (params.partition !== BROWSER_PARTITION || !isPageUrl(params.src ?? "")) {
      event.preventDefault();
      return;
    }
    ensureWebStore(getBrowserSession());
    delete prefs.preload;
    prefs.nodeIntegration = false;
    prefs.nodeIntegrationInSubFrames = false;
    prefs.contextIsolation = true;
    prefs.sandbox = true;
    prefs.webviewTag = false;
    prefs.scrollBounce = true;
  });
  win.webContents.on("did-attach-webview", (_event, page) => {
    preparePage(win, page);
    trackTab(page);
    trackHistory(page);
    host().followHistoryButtons(page);
    // A focused guest page's keys never reach the panel's dispatcher.
    let switching = false;
    page.on("before-input-event", (event, input) => {
      const mod = host().modifierKey === "metaKey";
      const key = input.key.toLowerCase();
      const modOnly = mod ? input.meta && !input.control : input.control && !input.meta;
      if (
        input.type === "keyDown" &&
        modOnly &&
        !input.alt &&
        (input.shift ? key === "b" || key === "f" : key === "e")
      ) {
        event.preventDefault();
        if (!win.isDestroyed())
          win.webContents.send("keybindings:keydown", {
            key,
            [host().modifierKey]: true,
            shiftKey: input.shift,
          });
        return;
      }
      if (input.type === "keyDown" && modOnly && !input.alt && !input.shift && key === "f") {
        event.preventDefault();
        if (!win.isDestroyed()) win.webContents.send("browser:find", { webContentsId: page.id });
        return;
      }
      // ⌃Tab's switcher, as Aside's: Tab (⇧ back) through the tabs while ⌃ is held, its release picks.
      if ((input.type === "keyUp" && input.key === "Control") || (!input.control && switching)) {
        switching = false;
        if (!win.isDestroyed()) win.webContents.send("browser:switchTabsDone");
        return;
      }
      if (
        input.type !== "keyDown" ||
        input.key !== "Tab" ||
        !input.control ||
        input.meta ||
        input.alt
      )
        return;
      event.preventDefault();
      switching = true;
      if (!win.isDestroyed()) win.webContents.send("browser:switchTabs", { back: input.shift });
    });
  });
}
