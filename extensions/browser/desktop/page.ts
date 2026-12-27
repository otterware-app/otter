import {
  Menu,
  clipboard,
  shell,
  type BrowserWindow,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
  type WebContents,
} from "electron";
import { record, siteOf, trackDiagnostics } from "./diagnostics.ts";
import { extensionMenuItems } from "./extensions/menus.ts";
import { host } from "./host.ts";
import { isPageUrl, popupPolicy, schemeOf } from "./navigation-policy.ts";

function openTab(win: BrowserWindow, page: WebContents, url: string, background = false): void {
  if (!isPageUrl(url) || win.isDestroyed()) return;
  win.webContents.send("browser:openTab", { url, background, from: page.id });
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
    if (open === "tab") openTab(win, page, url, disposition === "background-tab");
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

function contextMenu(
  win: BrowserWindow,
  page: WebContents,
  params: ContextMenuParams,
): MenuItemConstructorOptions[] {
  const groups: MenuItemConstructorOptions[][] = [];
  if (params.linkURL && isPageUrl(params.linkURL)) {
    groups.push([
      { label: "Open Link in New Tab", click: () => openTab(win, page, params.linkURL, true) },
      {
        label: "Open Link in Default Browser",
        click: () => void shell.openExternal(params.linkURL),
      },
      { label: "Copy Link Address", click: () => clipboard.writeText(params.linkURL) },
    ]);
  }
  if (params.mediaType === "image" && params.srcURL) {
    groups.push([
      { label: "Open Image in New Tab", click: () => openTab(win, page, params.srcURL, true) },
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
          openTab(win, page, `https://www.google.com/search?q=${encodeURIComponent(selection)}`),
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
