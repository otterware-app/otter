import { describe, expect, it } from "vite-plus/test";

import {
  msUntilNextMinute,
  popoverBounds,
  pressCloses,
  shortcutAnchor,
} from "./menu-bar-layout.ts";

const workArea = { x: 0, y: 24, width: 1440, height: 876 };

describe("popoverBounds", () => {
  it("opens under the item as a menu does, left edges together, just below the menu bar", () => {
    expect(popoverBounds({ x: 1000, y: 0, width: 40, height: 24 }, 300, 400, workArea)).toEqual({
      x: 1000,
      y: 30,
      width: 300,
      height: 400,
    });
  });

  it("keeps the window on screen under an icon at the right edge", () => {
    const bounds = popoverBounds({ x: 1420, y: 0, width: 20, height: 24 }, 300, 400, workArea);
    expect(bounds.x).toBe(1140);
  });

  it("shortens a window taller than the screen, keeping its top under the menu bar", () => {
    const bounds = popoverBounds({ x: 1000, y: 0, width: 40, height: 24 }, 300, 2000, workArea);
    expect(bounds).toMatchObject({ y: 30, height: 864 });
  });

  it("places the window on the display the icon is on", () => {
    const second = { x: 1440, y: -200, width: 1920, height: 1050 };
    const bounds = popoverBounds({ x: 3000, y: -230, width: 30, height: 30 }, 300, 400, second);
    expect(bounds).toMatchObject({ x: 3000, y: -194 });
  });
});

describe("pressCloses", () => {
  it("closes an open window", () => {
    expect(pressCloses(true, 1_000, 0)).toBe(true);
  });

  it("keeps closed a window the same press just hid by blurring it", () => {
    expect(pressCloses(false, 1_100, 1_000)).toBe(true);
  });

  it("opens a window closed a while ago", () => {
    expect(pressCloses(false, 5_000, 1_000)).toBe(false);
  });
});

describe("msUntilNextMinute", () => {
  it("waits for the next minute boundary", () => {
    expect(msUntilNextMinute(Date.UTC(2026, 10, 30, 9, 41, 15, 500))).toBe(44_500);
    expect(msUntilNextMinute(Date.UTC(2026, 10, 30, 9, 41))).toBe(60_000);
  });
});

describe("shortcutAnchor", () => {
  it("opens the window at the menu bar's right end, on screen", () => {
    const display = { bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea };
    const bounds = popoverBounds(shortcutAnchor(display), 300, 400, workArea);
    expect(bounds).toEqual({ x: 1140, y: 30, width: 300, height: 400 });
  });
});
