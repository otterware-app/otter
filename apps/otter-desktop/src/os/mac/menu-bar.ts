import {
  app,
  autoUpdater,
  BrowserWindow,
  globalShortcut,
  Menu,
  nativeImage,
  powerMonitor,
  screen,
  Tray,
  type Rectangle,
} from "electron";

import { MENU_BAR_SHOWN, MENU_BAR_TICK } from "@otter/contracts";

import { logger } from "../../logger.ts";
import { getPreloadPath, getWindowUrl } from "../../windows/window-paths.ts";
import type { MenuBar, MenuBarHost } from "../types.ts";
import { addPopoverGlass } from "./glass.ts";
import {
  msUntilNextMinute,
  popoverBounds,
  pressCloses,
  shortcutAnchor,
} from "./menu-bar-layout.ts";

const WIDTH = 300;
/** Index's menu bar panel's corners (generalpursuit/index), as macOS 26's. */
const RADIUS = 16;

export function menuBar(host: MenuBarHost): MenuBar {
  // Held here: a tray icon that is garbage collected disappears.
  let tray: Tray | null = null;
  let win: BrowserWindow | null = null;
  let height = 360;
  let pinned = false;
  let anchor: Rectangle | null = null;
  let blurHiddenAt = 0;
  let closesOnClick = false;
  let shortcut: string | null = null;
  let tick: NodeJS.Timeout | null = null;
  let enabled = false;

  const sendTick = () => {
    if (win && !win.webContents.isDestroyed()) win.webContents.send(MENU_BAR_TICK);
  };
  const scheduleTick = () => {
    if (tick) clearTimeout(tick);
    tick = setTimeout(() => {
      sendTick();
      scheduleTick();
    }, msUntilNextMinute(Date.now()));
  };
  const wake = () => {
    sendTick();
    scheduleTick();
  };

  function createWindow(): BrowserWindow {
    const created = new BrowserWindow({
      type: "panel",
      width: WIDTH,
      height,
      show: false,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      // See-through, over the glass laid behind the page.
      transparent: true,
      backgroundColor: "#00000000",
      webPreferences: {
        preload: getPreloadPath(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: true,
        backgroundThrottling: false,
      },
    });
    addPopoverGlass(created, RADIUS);
    host.prepareWindow(created);
    created.on("blur", () => {
      if (pinned || !created.isVisible()) return;
      created.hide();
      blurHiddenAt = Date.now();
    });
    // File > Close (⌘W) would close it: hide it instead, keeping its page loaded.
    created.webContents.on("before-input-event", (event, input) => {
      if (input.type === "keyDown" && input.meta && input.key.toLowerCase() === "w") {
        event.preventDefault();
        created.hide();
      }
    });
    // Its page draws the item, so a window closed from elsewhere (File > Close) comes back.
    created.on("closed", () => {
      if (win === created) win = enabled ? createWindow() : null;
    });
    created.loadURL(`${getWindowUrl("index.html")}#/menubar`).catch((error: unknown) => {
      if (!created.isDestroyed()) logger.error("menuBar", "Failed to load the window", error);
    });
    return created;
  }

  function place(): void {
    if (!win || !anchor) return;
    const { workArea } = screen.getDisplayMatching(anchor);
    win.setBounds(popoverBounds(anchor, WIDTH, height, workArea));
  }

  function show(bounds: Rectangle): void {
    win ??= createWindow();
    anchor = bounds;
    place();
    win.show();
    win.focus();
    win.webContents.send(MENU_BAR_SHOWN);
  }

  function hide(): void {
    if (win?.isVisible()) win.hide();
  }

  // With no item to open it under (nothing to show right now), it opens at the right of the
  // menu bar of the display the pointer is on.
  const anchorNow = () =>
    tray?.getBounds() ??
    shortcutAnchor(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()));
  const toggle = () => (win?.isVisible() ? hide() : show(anchorNow()));

  // A shortcut macOS won't give us leaves the one that works.
  function setShortcut(next: string | null): void {
    if (next === shortcut) return;
    if (next) {
      try {
        if (!globalShortcut.register(next, toggle)) {
          logger.warn("menuBar", "Shortcut is taken", { shortcut: next });
          return;
        }
      } catch (error) {
        logger.warn("menuBar", "Shortcut not registered", { shortcut: next, error: String(error) });
        return;
      }
    }
    if (shortcut) globalShortcut.unregister(shortcut);
    shortcut = next;
  }

  function addTray(): Tray {
    const created = new Tray(nativeImage.createEmpty());
    created.setIgnoreDoubleClickEvents(true);
    created.on("mouse-down", () => {
      closesOnClick = pressCloses(win?.isVisible() ?? false, Date.now(), blurHiddenAt);
    });
    created.on("click", (_event, bounds) => {
      if (closesOnClick) hide();
      else show(bounds.width > 0 ? bounds : created.getBounds());
    });
    created.on("right-click", () => {
      hide();
      created.popUpContextMenu(
        Menu.buildFromTemplate([
          { label: `Open ${app.getName()}`, click: host.openApp },
          { label: "Settings…", click: host.openSettings },
          { type: "separator" },
          { role: "quit" },
        ]),
      );
    });
    return created;
  }

  function enable(): void {
    win = createWindow();
    scheduleTick();
    powerMonitor.on("resume", wake);
    powerMonitor.on("unlock-screen", wake);
  }

  function disable(): void {
    setShortcut(null);
    if (tick) clearTimeout(tick);
    tick = null;
    powerMonitor.off("resume", wake);
    powerMonitor.off("unlock-screen", wake);
    const closing = win;
    win = null;
    closing?.destroy();
    tray?.destroy();
    tray = null;
    pinned = false;
  }

  // Gone before the app closes its windows, so the one closed above isn't made again: a quit
  // closes them after before-quit, an update's restart before it.
  app.on("before-quit", disable);
  autoUpdater.on("before-quit-for-update", disable);

  return {
    configure({ enabled: next, shortcut: keys }) {
      if (next && !enabled) enable();
      if (!next && enabled) disable();
      enabled = next;
      if (enabled) setShortcut(keys);
    },
    setTray({ image, title, tooltip }) {
      if (!enabled) return;
      // Nothing to say: the item goes and gives the menu bar its room back.
      if (!image && !title) {
        tray?.destroy();
        tray = null;
        return;
      }
      tray ??= addTray();
      const base64 = image?.match(/^data:image\/png;base64,(.+)$/)?.[1];
      const icon = base64
        ? nativeImage.createFromBuffer(Buffer.from(base64, "base64"), { scaleFactor: 2 })
        : nativeImage.createEmpty();
      icon.setTemplateImage(true);
      tray.setImage(icon);
      tray.setTitle(title, { fontType: "monospacedDigit" });
      tray.setToolTip(tooltip);
    },
    setHeight(next) {
      height = next;
      if (win?.isVisible()) place();
    },
    setPinned(next) {
      pinned = next;
    },
    hide,
    openEvent(event) {
      host.openEvent(event);
      if (!pinned) hide();
    },
  };
}
