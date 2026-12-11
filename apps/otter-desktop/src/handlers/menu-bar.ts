import { ipcMain } from "electron";

import {
  MENU_BAR_HIDE,
  MENU_BAR_OPEN_EVENT,
  MENU_BAR_SET_HEIGHT,
  MENU_BAR_SET_PINNED,
  MENU_BAR_SET_TRAY,
} from "@otter/contracts";

import { menuBar } from "../windows/menu-bar.ts";

export function registerMenuBarHandlers(): void {
  if (!menuBar) return;
  const bar = menuBar;

  ipcMain.handle(MENU_BAR_SET_TRAY, (_event, params: unknown) => {
    const p = params as { image?: unknown; title?: unknown; tooltip?: unknown } | undefined;
    if (
      (p?.image !== null && typeof p?.image !== "string") ||
      typeof p.title !== "string" ||
      typeof p.tooltip !== "string"
    ) {
      return;
    }
    bar.setTray({ image: p.image, title: p.title, tooltip: p.tooltip });
  });

  ipcMain.handle(MENU_BAR_SET_HEIGHT, (_event, params: unknown) => {
    const height = (params as { height?: unknown } | undefined)?.height;
    if (typeof height === "number" && Number.isFinite(height) && height > 0) bar.setHeight(height);
  });

  ipcMain.handle(MENU_BAR_SET_PINNED, (_event, params: unknown) => {
    const pinned = (params as { pinned?: unknown } | undefined)?.pinned;
    if (typeof pinned === "boolean") bar.setPinned(pinned);
  });

  ipcMain.handle(MENU_BAR_HIDE, () => bar.hide());

  ipcMain.handle(MENU_BAR_OPEN_EVENT, (_event, params: unknown) => {
    const p = params as Record<string, unknown> | undefined;
    if (
      typeof p?.accountId === "string" &&
      typeof p.calendarId === "string" &&
      typeof p.id === "string" &&
      typeof p.startMs === "number"
    )
      bar.openEvent({
        accountId: p.accountId,
        calendarId: p.calendarId,
        id: p.id,
        startMs: p.startMs,
      });
  });
}
