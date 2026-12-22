import * as Effect from "effect/Effect";
import { handleShell } from "./ipc.ts";
import { app, nativeImage } from "electron";

import { invokeBackend, tempFile } from "../backend-host.ts";
import { logger } from "../logger.ts";
import { hostOS } from "../os/index.ts";
import { takePendingMailto } from "../services/mailto-target.ts";
import { takePendingOpenMessage } from "../services/open-message-target.ts";
import { focusMainWindow, openPlaceWindow } from "../windows/main-window.ts";
import { setSettingsTarget, takeSettingsTarget } from "../windows/settings-window.ts";
import { registerSupportHandlers } from "./support.ts";
import { registerBrowserHandlers } from "@otter/extension-browser/main";

export function registerHandlers(): void {
  registerBrowserHandlers();
  handleShell("window:openSettings", async (_event, params: unknown) => {
    const p = params as { pane?: unknown; item?: unknown } | undefined;
    const pane =
      typeof p?.pane === "string" && /^[a-z][a-z0-9-]*$/.test(p.pane) ? p.pane : undefined;
    const item = pane && typeof p?.item === "string" ? p.item : undefined;
    setSettingsTarget({ pane, item });
    (await focusMainWindow()).webContents.send("settings:open");
  });

  handleShell("window:open", (_event, params: unknown) => {
    const href = (params as { href?: unknown } | undefined)?.href;
    if (typeof href === "string" && href.startsWith("/")) openPlaceWindow(href);
  });

  handleShell("window:getSettingsTarget", async () => takeSettingsTarget());

  handleShell("window:takePendingOpenMessage", async () => takePendingOpenMessage());

  handleShell("app:takePendingMailto", async () => takePendingMailto());

  handleShell("app:getDefaultMailStatus", async () => {
    const isDefault = app.isDefaultProtocolClient("mailto");
    return { isDefault };
  });

  handleShell("app:setDefaultMailApp", async (_event, params: unknown) => {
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

  handleShell("app:listMailApps", async () => hostOS.mailApps.list());

  handleShell("gmail:dragAttachment", async (event, params: unknown) => {
    const p = params as Record<string, unknown> | undefined;
    const { accountId, messageId, attachmentId, filename } = p ?? {};
    if (
      typeof accountId !== "string" ||
      typeof messageId !== "string" ||
      typeof attachmentId !== "string" ||
      typeof filename !== "string"
    ) {
      throw new Error("Invalid parameters for gmail:dragAttachment.");
    }
    const bytes = await invokeBackend("desktop:attachmentBytes", {
      accountId,
      messageId,
      attachmentId,
    });
    const file = await Effect.runPromise(tempFile(filename, bytes));
    const icon = await nativeImage
      .createThumbnailFromPath(file, { width: 64, height: 64 })
      .catch(() => nativeImage.createEmpty());
    // Electron requires a non-empty drag image.
    event.sender.startDrag({
      file,
      icon: icon.isEmpty() ? await app.getFileIcon(file, { size: "normal" }) : icon,
    });
    return { ok: true };
  });

  registerSupportHandlers();

  logger.info("handlers", "✓ IPC handlers registered");
}
