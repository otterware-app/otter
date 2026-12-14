import { TOPBAR_HEIGHT } from "@otter/ui/lib/workspace";
import { app } from "electron";

import type { HostOS } from "../types.ts";
import { agentNotifications } from "./agent-notifications.ts";
import { addWindowGlass } from "./glass.ts";
import { listMailApps, setDefaultMailApp } from "./mail-apps.ts";
import { menuBar } from "./menu-bar.ts";
import { macTerminals } from "./terminals.ts";

const WINDOW_BUTTON_RADIUS = 7;

export const macOS: HostOS = {
  agentNotifications,
  menuBar,
  modifierKey: "metaKey",

  mainWindowOptions: () => ({
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 14, y: TOPBAR_HEIGHT / 2 - WINDOW_BUTTON_RADIUS },
    // See-through, over the glass prepareWindow lays behind the page.
    transparent: true,
    backgroundColor: "#00000000",
    webPreferences: {
      scrollBounce: true,
    },
  }),
  prepareWindow: addWindowGlass,

  applicationMenu: (items) => [
    {
      label: app.getName(),
      submenu: [
        items.about,
        items.checkForUpdates,
        { type: "separator" },
        { ...items.settings, accelerator: "Command+," },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    { label: "File", submenu: items.file },
    {
      label: "Edit",
      submenu: [
        ...items.edit,
        { type: "separator" },
        { label: "Speech", submenu: [{ role: "startSpeaking" }, { role: "stopSpeaking" }] },
      ],
    },
    { label: "View", submenu: items.view },
    { label: "Go", submenu: items.go },
    { label: "Mailbox", submenu: items.mailbox },
    { role: "windowMenu" },
    { role: "help", submenu: items.help },
  ],

  launchedAtLogin: () => app.getLoginItemSettings().wasOpenedAtLogin,
  showInTray: () => {},

  installsUpdatesOnQuit: true,
  notificationSubtitles: true,

  prepareSecrets: () => {},

  setLaunchAtLogin: (enabled) => app.setLoginItemSettings({ openAtLogin: enabled }),
  setBadge: (count) => app.dock?.setBadge(count > 0 ? String(count) : ""),

  mailApps: { list: listMailApps, setDefault: setDefaultMailApp },
  terminals: macTerminals,
};
