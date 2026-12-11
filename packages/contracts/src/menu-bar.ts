/**
 * Otter in the Mac's menu bar: main owns the item and the small window under it; that window
 * (the `/menubar` route) draws the item and says what it shows.
 */

/** Renderer → main: what the item shows; no image and no title remove it. */
export const MENU_BAR_SET_TRAY = "menuBar:setTray";
export type MenuBarTray = {
  /** A PNG data URL drawn at 2x for an 18pt-high template image, or null for no icon. */
  image: string | null;
  /** Text beside the icon (the custom clock), empty for none. */
  title: string;
  /** Hover text: the full date. */
  tooltip: string;
};

/** Renderer → main: the window's content height in CSS pixels, so it fits without scrolling. */
export const MENU_BAR_SET_HEIGHT = "menuBar:setHeight";
export type MenuBarHeight = { height: number };

/** Renderer → main: keep the window open when it loses focus. */
export const MENU_BAR_SET_PINNED = "menuBar:setPinned";
export type MenuBarPinned = { pinned: boolean };

/** Renderer → main: close the window (Escape). */
export const MENU_BAR_HIDE = "menuBar:hide";

/** Renderer → main: open this event in the main window's Calendar (as `calendar:openEvent`). */
export const MENU_BAR_OPEN_EVENT = "menuBar:openEvent";
export type MenuBarEvent = { accountId: string; calendarId: string; id: string; startMs: number };

/** Main → renderer: the window was just shown (it opens on today, unless a new event is being written). */
export const MENU_BAR_SHOWN = "menuBar:shown";

/** Main → renderer: a new minute began, or the Mac woke or was unlocked: redraw the tray. */
export const MENU_BAR_TICK = "menuBar:tick";
