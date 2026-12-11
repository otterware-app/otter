import { app, ipcMain, nativeImage } from "electron";

import { invokeBackend, tempFile } from "../backend-host.ts";
import { broadcast } from "../ipc.ts";
import { logger } from "../logger.ts";
import { hostOS } from "../os/index.ts";
import { takePendingMailto } from "../services/mailto-target.ts";
import { takePendingOpenMessage } from "../services/open-message-target.ts";
import { focusMainWindow, openPlaceWindow } from "../windows/main-window.ts";
import { setSettingsTarget, takeSettingsTarget } from "../windows/settings-window.ts";
import { registerMenuBarHandlers } from "./menu-bar.ts";
import { registerSupportHandlers } from "./support.ts";
import { registerBrowserHandlers } from "@otter/browser/main";

export function registerHandlers(): void {
  registerBrowserHandlers();
  ipcMain.handle("window:openSettings", async (_event, params: unknown) => {
    const p = params as { pane?: unknown; item?: unknown } | undefined;
    const pane =
      p?.pane === "general" ||
      p?.pane === "accounts" ||
      p?.pane === "appearance" ||
      p?.pane === "keybindings" ||
      p?.pane === "mail" ||
      p?.pane === "calendar" ||
      p?.pane === "drive" ||
      p?.pane === "agents" ||
      p?.pane === "integrations" ||
      p?.pane === "browser"
        ? p.pane
        : undefined;
    const item = pane && typeof p?.item === "string" ? p.item : undefined;
    setSettingsTarget({ pane, item });
    (await focusMainWindow()).webContents.send("settings:open");
  });

  ipcMain.handle("window:open", (_event, params: unknown) => {
    const href = (params as { href?: unknown } | undefined)?.href;
    if (typeof href === "string" && href.startsWith("/")) openPlaceWindow(href);
  });

  ipcMain.handle("window:getSettingsTarget", async () => takeSettingsTarget());

  ipcMain.handle("window:takePendingOpenMessage", async () => takePendingOpenMessage());

  ipcMain.handle("app:takePendingMailto", async () => takePendingMailto());

  ipcMain.handle("app:getDefaultMailStatus", async () => {
    const isDefault = app.isDefaultProtocolClient("mailto");
    return { isDefault };
  });

  ipcMain.handle("app:setDefaultMailApp", async (_event, params: unknown) => {
    const id = (params as { id?: unknown } | undefined)?.id;
    if (typeof id === "string" && id.length > 0) {
      await hostOS.mailApps.setDefault(id);
      logger.info("handlers", "setDefaultMailApp", { id });
      return { ok: true };
    }
    const ok = app.setAsDefaultProtocolClient("mailto");
    logger.info("handlers", "setDefaultMailApp", { ok });
    return { ok };
  });

  ipcMain.handle("app:listMailApps", async () => hostOS.mailApps.list());

  ipcMain.handle("gmail:dragAttachment", async (event, params: unknown) => {
    const p = params as Record<string, unknown> | undefined;
    const { accountId, messageId, attachmentId, filename, taskId } = p ?? {};
    if (
      typeof accountId !== "string" ||
      typeof messageId !== "string" ||
      typeof attachmentId !== "string" ||
      typeof filename !== "string"
    ) {
      throw new Error("Invalid parameters for gmail:dragAttachment.");
    }
    const drag = async () => {
      const bytes = (await invokeBackend("desktop:attachmentBytes", {
        accountId,
        messageId,
        attachmentId,
      })) as Uint8Array;
      const file = await tempFile(filename, bytes);
      const icon = await nativeImage
        .createThumbnailFromPath(file, { width: 64, height: 64 })
        .catch(() => nativeImage.createEmpty());
      // Electron requires a non-empty drag image.
      event.sender.startDrag({
        file,
        icon: icon.isEmpty() ? await app.getFileIcon(file, { size: "normal" }) : icon,
      });
      return { ok: true };
    };
    if (typeof taskId !== "string") return drag();
    void drag().then(
      (result) => broadcast("task:done", { taskId, result }),
      (err: unknown) =>
        broadcast("task:done", { taskId, error: err instanceof Error ? err.message : String(err) }),
    );
    return { accepted: true };
  });

  registerSupportHandlers();
  registerMenuBarHandlers();

  logger.info("handlers", "✓ IPC handlers registered");
}
