import { hostOS } from "../os/index.ts";
import { addContextMenu } from "./context-menu.ts";
import { focusMainWindow, openLinksExternally } from "./main-window.ts";
import { setSettingsTarget } from "./settings-window.ts";

export const menuBar =
  hostOS.menuBar?.({
    openApp: () => void focusMainWindow(),
    openSettings: async () => {
      setSettingsTarget({ pane: "general" });
      (await focusMainWindow()).webContents.send("settings:open");
    },
    openEvent: async (event) =>
      (await focusMainWindow()).webContents.send("calendar:openEvent", event),
    prepareWindow(win) {
      openLinksExternally(win);
      addContextMenu(win);
    },
  }) ?? null;
