import {
  app,
  ipcMain,
  type IpcMainInvokeEvent,
  type ServiceWorkerMain,
  type WebContents,
} from "electron";

import { getBrowserSession } from "./browser.ts";
import { debuggerCalls, releaseDebuggers } from "./extensions/debugger.ts";
import { emit, forgetListeners, onListen } from "./extensions/events.ts";
import type { Call } from "./extensions/manifest.ts";
import { menuCalls, clearMenus } from "./extensions/menus.ts";
import { notificationCalls, clearNotifications } from "./extensions/notifications.ts";
import { serviceCalls, clearPrivacy } from "./extensions/services.ts";
import { activateTab, tabCreated, tabCalls, trackBrowserTab } from "./extensions/tabs.ts";
import {
  actionCalls,
  actionsChanged,
  clearActions,
  clearTabActions,
} from "./extensions/toolbar.ts";
import { handleBrowser } from "./ipc.ts";
import { enableNativeMessaging } from "./native-messaging-ipc.ts";
import { browserOS } from "./os/index.ts";

export {
  listExtensions,
  loadUnpacked,
  reachOf,
  removeExtension,
  setExtensionEnabled,
  type BrowserExtension,
} from "./extensions/catalog.ts";
export { extensionDebugs } from "./extensions/debugger.ts";
export { extensionMenuItems } from "./extensions/menus.ts";
export { createTab, currentTabId, openTabIds } from "./extensions/tabs.ts";
export { extensionActions, runAction, type ExtensionAction } from "./extensions/toolbar.ts";

export function trackTab(contents: WebContents) {
  trackBrowserTab(contents, clearTabActions);
}
export function setActiveTab(tabId: number) {
  if (activateTab(tabId)) actionsChanged();
}

function unloaded(id: string) {
  forgetListeners(id);
  clearMenus(id);
  clearPrivacy(id);
  releaseDebuggers(id);
  clearActions(id);
  clearNotifications(id);
  actionsChanged();
}

const calls: Record<string, Call> = {
  ...actionCalls,
  ...tabCalls,
  ...menuCalls,
  ...notificationCalls,
  ...debuggerCalls,
  ...serviceCalls,
};

function callerOk(extensionId: string, url: string | undefined): boolean {
  return Boolean(url?.startsWith(`chrome-extension://${extensionId}/`));
}

async function handleCall(
  extensionId: string,
  name: string,
  args: unknown[],
  sender: WebContents | null,
) {
  const extension = getBrowserSession().extensions.getExtension(extensionId);
  const call = Object.hasOwn(calls, name) ? calls[name] : undefined;
  if (!extension || !call) throw new Error(`chrome.${name} isn't available here.`);
  return call(extension, Array.isArray(args) ? args : [], sender);
}

type WorkerEvent = { serviceWorker?: ServiceWorkerMain; type?: string };

function senderUrl(event: IpcMainInvokeEvent | WorkerEvent): string | undefined {
  const worker = (event as WorkerEvent).serviceWorker;
  if (worker) return worker.scope;
  return (event as IpcMainInvokeEvent).senderFrame?.url;
}

const workersWired = new WeakSet<ServiceWorkerMain>();

function wire(target: { handle: typeof ipcMain.handle }, fromWorker: boolean): void {
  target.handle("crx:call", async (event, extensionId: string, name: string, args: unknown[]) => {
    if (typeof extensionId !== "string" || !callerOk(extensionId, senderUrl(event))) {
      throw new Error("Not an extension of this browser.");
    }
    const sender = fromWorker ? null : (event as IpcMainInvokeEvent).sender;
    return handleCall(extensionId, name, args, sender ?? null);
  });
  target.handle("crx:listen", (event, extensionId: string, name: string) => {
    if (typeof extensionId !== "string" || !callerOk(extensionId, senderUrl(event))) return;
    if (typeof name !== "string" || !getBrowserSession().extensions.getExtension(extensionId))
      return;
    const page = fromWorker ? undefined : (event as IpcMainInvokeEvent).sender;
    onListen(extensionId, name, page);
  });
}

export function setupExtensions(preloadPath: string): void {
  const ses = getBrowserSession();
  enableNativeMessaging(ses, browserOS.nativeMessagingDirectories());
  for (const type of ["frame", "service-worker"] as const) {
    ses.registerPreloadScript({ id: `otter-extensions-${type}`, type, filePath: preloadPath });
  }
  wire(ipcMain, false);
  handleBrowser("browser:tabCreated", (_event, params: unknown) => {
    const { requestId, webContentsId } = (params ?? {}) as {
      requestId?: unknown;
      webContentsId?: unknown;
    };
    if (typeof requestId !== "string" || typeof webContentsId !== "number") return;
    tabCreated(requestId, webContentsId);
  });
  // A worker's calls may arrive on its own ipc rather than ipcMain.
  ses.serviceWorkers.on("running-status-changed", ({ versionId, runningStatus }) => {
    if (runningStatus !== "starting" && runningStatus !== "running") return;
    const worker = ses.serviceWorkers.getWorkerFromVersionID(versionId);
    if (!worker || workersWired.has(worker) || !worker.scope.startsWith("chrome-extension://")) {
      return;
    }
    workersWired.add(worker);
    wire(worker.ipc as unknown as { handle: typeof ipcMain.handle }, true);
  });
  ses.extensions.on("extension-loaded", actionsChanged);
  ses.extensions.on("extension-unloaded", (_event, extension) => unloaded(extension.id));
  const focus = (windowId: number) => emit(() => ["windows.onFocusChanged", [windowId]]);
  app.on("browser-window-focus", (_event, window) => focus(window.id));
  app.on("browser-window-blur", () => focus(-1));
}
