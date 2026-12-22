import type { BrowserWindow } from "electron";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { expect, it, vi } from "vite-plus/test";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "otter-frame-"));
vi.mock("electron", () => ({
  app: { getPath: () => home },
  screen: { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1600, height: 1000 } }] },
}));

it("restores readable frames and keeps unrelated window data when the window moves", async () => {
  const file = path.join(home, "window-state.json");
  const bounds = { x: 12, y: 15, width: 800, height: 640 };
  const frames = { mail: { ...bounds, display: "laptop" }, other: { future: true }, broken: null };
  try {
    fs.writeFileSync(file, JSON.stringify(frames));
    const { savedFrame, trackFrame, flushWindowFrames } = await import("./window-state.ts");
    expect(savedFrame("mail")).toMatchObject(bounds);
    expect(savedFrame("broken")).toBeNull();
    expect(savedFrame("other")).toBeNull();
    trackFrame("mail", {
      on: vi.fn(),
      isDestroyed: () => false,
      isMinimized: () => false,
      isFullScreen: () => false,
      isMaximized: () => true,
      getNormalBounds: () => ({ ...bounds, x: 48 }),
    } as unknown as BrowserWindow);
    flushWindowFrames();
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({
      ...frames,
      mail: { ...frames.mail, x: 48, maximized: true },
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
