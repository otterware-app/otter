import * as Effect from "effect/Effect";
import { BrowserWindow, dialog } from "electron";
import * as fs from "node:fs/promises";

import { importFromBrowser, importSources } from "./browser-import.ts";
import { diagnosticsReport } from "./diagnostics.ts";
import { setActiveTab } from "./extensions.ts";
import {
  listExtensions,
  loadUnpacked,
  removeExtension,
  setExtensionEnabled,
} from "./extensions/catalog.ts";
import { extensionActions, runAction } from "./extensions/toolbar.ts";
import { clearHistory } from "./history.ts";
import { host } from "./host.ts";
import { handleBrowser } from "./ipc.ts";
import { forgetPermissions } from "./permissions.ts";
import { getBrowserSession } from "./session.ts";

async function clearBrowsingData(origin?: string): Promise<void> {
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

export function registerBrowserHandlers(): void {
  handleBrowser("browser:extensions", () => listExtensions());

  handleBrowser("browser:removeExtension", async (_event, id: unknown) => {
    if (typeof id !== "string") throw new Error("Invalid parameters for browser:removeExtension.");
    host().logger.info("browser", "Remove extension", { id });
    await Effect.runPromise(removeExtension(id));
  });

  handleBrowser("browser:setExtensionEnabled", async (_event, params: unknown) => {
    const { id, enabled } = (params ?? {}) as { id?: unknown; enabled?: unknown };
    if (typeof id !== "string" || typeof enabled !== "boolean") {
      throw new Error("Invalid parameters for browser:setExtensionEnabled.");
    }
    await Effect.runPromise(setExtensionEnabled(id, enabled));
  });

  handleBrowser("browser:loadUnpacked", (event) =>
    Effect.runPromise(loadUnpacked(BrowserWindow.fromWebContents(event.sender))),
  );

  handleBrowser("browser:extensionActions", () => extensionActions());

  handleBrowser("browser:runAction", (_event, params: unknown) => {
    const { id, anchor } = (params ?? {}) as {
      id?: unknown;
      anchor?: { x?: unknown; y?: unknown; width?: unknown; height?: unknown };
    };
    const box = [anchor?.x, anchor?.y, anchor?.width, anchor?.height];
    if (typeof id !== "string" || !box.every((n) => typeof n === "number")) {
      throw new Error("Invalid parameters for browser:runAction.");
    }
    const [x, y, width, height] = box as number[];
    runAction(id, { x: x!, y: y!, width: width!, height: height! });
  });

  handleBrowser("browser:activeTab", (_event, webContentsId: unknown) => {
    if (typeof webContentsId === "number") setActiveTab(webContentsId);
  });

  handleBrowser("browser:clearData", async (_event, params: unknown) => {
    const origin = (params as { origin?: unknown } | undefined)?.origin;
    if (origin !== undefined && (typeof origin !== "string" || !/^https?:\/\//.test(origin))) {
      throw new Error("Invalid parameters for browser:clearData.");
    }
    host().logger.info("browser", "Clear browsing data", { of: origin ? "one site" : "all" });
    await clearBrowsingData(origin);
  });

  handleBrowser("browser:diagnostics", (_event, params: unknown) => {
    const { minutes, sites } = (params ?? {}) as { minutes?: unknown; sites?: unknown };
    if (typeof minutes !== "number" || typeof sites !== "boolean") {
      throw new Error("Invalid parameters for browser:diagnostics.");
    }
    return diagnosticsReport({ minutes, sites });
  });

  handleBrowser("browser:saveDiagnostics", async (event, text: unknown) => {
    if (typeof text !== "string")
      throw new Error("Invalid parameters for browser:saveDiagnostics.");
    const window = BrowserWindow.fromWebContents(event.sender);
    const options = { defaultPath: "otter-browser-diagnostics.json" };
    const result = window
      ? await dialog.showSaveDialog(window, options)
      : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return false;
    await fs.writeFile(result.filePath, text);
    return true;
  });

  handleBrowser("browser:importSources", () => importSources());

  handleBrowser("browser:import", async (_event, params: unknown) => {
    const { source, cookies, extensions } = (params ?? {}) as {
      source?: unknown;
      cookies?: unknown;
      extensions?: unknown;
    };
    if (
      typeof source !== "string" ||
      typeof cookies !== "boolean" ||
      !Array.isArray(extensions) ||
      !extensions.every((id) => typeof id === "string")
    ) {
      throw new Error("Invalid parameters for browser:import.");
    }
    host().logger.info("browser", "Import from browser", {
      source,
      cookies,
      extensions: extensions.length,
    });
    return Effect.runPromise(importFromBrowser(source, { cookies, extensions }));
  });
}
