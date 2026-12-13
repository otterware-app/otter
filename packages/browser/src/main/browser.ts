import { handleBrowser } from "./ipc.ts";
import {
  BrowserWindow,
  Menu,
  app,
  clipboard,
  ClipboardItem,
  dialog,
  session,
  shell,
  webContents,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
  type Session,
  type WebContents,
} from "electron";
import { installChromeWebStore, updateExtensions } from "electron-chrome-web-store";

import { extensionMenuItems, reachOf, setupExtensions, trackTab } from "./extensions.ts";
import { host, setBrowserHost, type BrowserHost } from "./host.ts";
import {
  checkPermission,
  forgetPermissions,
  requestPermission,
  setupPermissionPrompts,
} from "./permissions.ts";
import { setupThumbnails } from "./thumbnails.ts";
import { setupAgentBrowser } from "./agent.ts";
import { record, setupDiagnostics, siteOf, trackDiagnostics } from "./diagnostics.ts";
import { setupDownloads } from "./downloads.ts";
import { clearHistory, setupHistory, trackHistory } from "./history.ts";

export const BROWSER_PARTITION = "persist:browser";

/** What a tab may load: the address bar's, a link opened in a new tab's. */
export function isPageUrl(url: string): boolean {
  return /^(https?|chrome-extension):/i.test(url);
}

type Popup = { open: "window" | "tab" | "none"; reason: string };

/**
 * What a page opening a window gets (window.open, a target=_blank link), apart from what a tab
 * may load: a blank window its opener fills or navigates, or a blob of the opener's own origin,
 * open as a window, the only place that keeps its opener; nothing else outside pages.
 */
export function popupPolicy(url: string, disposition: string, openers: string[]): Popup {
  const parsed = URL.parse(url);
  if (!parsed) return { open: "none", reason: "malformed" };
  if (isPageUrl(url)) {
    return disposition === "new-window"
      ? { open: "window", reason: "popup" }
      : { open: "tab", reason: "tab" };
  }
  if (parsed.protocol === "about:" && parsed.pathname === "blank") {
    return { open: "window", reason: "blank" };
  }
  if (parsed.protocol === "blob:") {
    const origin = parsed.origin;
    const own =
      /^https?:/.test(origin) && openers.some((opener) => URL.parse(opener)?.origin === origin);
    return own
      ? { open: "window", reason: "same-origin-blob" }
      : { open: "none", reason: "foreign-blob" };
  }
  return { open: "none", reason: "scheme" };
}

export function getBrowserSession(): Session {
  return session.fromPartition(BROWSER_PARTITION);
}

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

/** `preloadPath`: the built `@otter/browser/preload/extensions`, beside the app's main. */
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

export async function clearBrowsingData(origin?: string): Promise<void> {
  const ses = getBrowserSession();
  await ses.clearStorageData({
    ...(origin ? { origin } : {}),
    storages: ["cookies", "filesystem", "indexdb", "localstorage", "cachestorage"],
  });
  forgetPermissions(origin);
  if (!origin) {
    clearHistory();
    await ses.clearCache();
    await ses.clearAuthCache();
  }
}

export function focusedBrowserPage(): WebContents | null {
  const focused = webContents.getFocusedWebContents();
  return focused && focused.getType() === "webview" && focused.session === getBrowserSession()
    ? focused
    : null;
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
        (input.shift ? key === "b" || key === "f" : key === "i")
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

function openTab(win: BrowserWindow, url: string, background = false): void {
  if (!isPageUrl(url) || win.isDestroyed()) return;
  win.webContents.send("browser:openTab", { url, background });
}

export function preparePage(win: BrowserWindow, page: WebContents): void {
  trackDiagnostics(page);
  page.setWindowOpenHandler(({ url, disposition, referrer }) => {
    const { open, reason } = popupPolicy(url, disposition, [page.getURL(), referrer.url]);
    record({
      event: "popup",
      tab: page.id,
      disposition,
      open,
      reason,
      ...(isPageUrl(url) ? siteOf(url, page.getURL()) : { scheme: schemeOf(url) }),
    });
    // A popup (a site's sign-in window) stays one: it reports back to its opener. The window
    // takes its opener's session, sandbox and isolation.
    if (open === "window") {
      return { action: "allow", overrideBrowserWindowOptions: { width: 520, height: 680 } };
    }
    if (open === "tab") openTab(win, url, disposition === "background-tab");
    else host().logger.info("browser", "Refused a window a page opened", { reason, disposition });
    return { action: "deny" };
  });
  page.on("did-create-window", (popup) => {
    record({ event: "popup-opened", tab: page.id, popup: popup.webContents.id });
    preparePage(win, popup.webContents);
  });
  page.on("context-menu", (_event, params) => {
    Menu.buildFromTemplate(contextMenu(win, page, params)).popup({ window: win });
  });
}

const SCHEMES = new Set(["about", "blob", "data", "javascript", "file", "mailto"]);

/** A known scheme's name, else "other": an app's own scheme says what's installed. */
const schemeOf = (url: string) => {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase() ?? "";
  return SCHEMES.has(scheme) ? scheme : "other";
};

function contextMenu(
  win: BrowserWindow,
  page: WebContents,
  params: ContextMenuParams,
): MenuItemConstructorOptions[] {
  const groups: MenuItemConstructorOptions[][] = [];
  if (params.linkURL && isPageUrl(params.linkURL)) {
    groups.push([
      { label: "Open Link in New Tab", click: () => openTab(win, params.linkURL, true) },
      {
        label: "Open Link in Default Browser",
        click: () => void shell.openExternal(params.linkURL),
      },
      { label: "Copy Link Address", click: () => clipboard.writeText(params.linkURL) },
    ]);
  }
  if (params.mediaType === "image" && params.srcURL) {
    groups.push([
      { label: "Open Image in New Tab", click: () => openTab(win, params.srcURL, true) },
      { label: "Copy Image", click: () => page.copyImageAt(params.x, params.y) },
      { label: "Copy Image Address", click: () => clipboard.writeText(params.srcURL) },
    ]);
  }
  const selection = params.selectionText.trim();
  if (params.isEditable) {
    groups.push(...host().editingItems(page, params));
  } else if (selection) {
    const quoted = selection.length > 30 ? `${selection.slice(0, 30)}…` : selection;
    groups.push([
      { label: "Copy", click: () => page.copy() },
      {
        label: `Search Google for “${quoted}”`,
        click: () =>
          openTab(win, `https://www.google.com/search?q=${encodeURIComponent(selection)}`),
      },
    ]);
  }
  if (groups.length === 0) {
    const history = page.navigationHistory;
    groups.push([
      { label: "Back", enabled: history.canGoBack(), click: () => history.goBack() },
      { label: "Forward", enabled: history.canGoForward(), click: () => history.goForward() },
      { label: "Reload", click: () => page.reload() },
    ]);
  }
  const fromExtensions = extensionMenuItems(page, params);
  if (fromExtensions.length > 0) groups.push(fromExtensions);
  groups.push([{ label: "Inspect Element", click: () => page.inspectElement(params.x, params.y) }]);
  return groups.flatMap((group, i) => (i === 0 ? group : [{ type: "separator" }, ...group]));
}
