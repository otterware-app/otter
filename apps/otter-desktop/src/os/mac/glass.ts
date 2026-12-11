import { app, type BrowserWindow } from "electron";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { logger } from "../../logger.ts";

type GlassAddon = { supported(): boolean; attach(handle: Buffer, cornerRadius?: number): boolean };

function addonPath(): string | null {
  if (app.isPackaged) return path.join(process.resourcesPath, "bin", "glass.node");
  const repoRoot = path.resolve(__dirname, "..", "..", "..");
  const local = path.join(repoRoot, "native", "glass", ".build", "glass.node");
  if (existsSync(local)) return local;
  try {
    const dotGit = path.join(repoRoot, ".git");
    if (statSync(dotGit).isFile()) {
      const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(dotGit, "utf8"));
      const gitDir = match ? path.resolve(repoRoot, match[1]!.trim()) : null;
      const commonFile = gitDir ? path.join(gitDir, "commondir") : null;
      if (gitDir && commonFile && existsSync(commonFile)) {
        const commonDir = path.resolve(gitDir, readFileSync(commonFile, "utf8").trim());
        const mainBuilt = path.join(commonDir, "..", "native", "glass", ".build", "glass.node");
        if (existsSync(mainBuilt)) return mainBuilt;
      }
    }
  } catch {
    // No fallback available.
  }
  return null;
}

let addon: GlassAddon | null | undefined;

function glassAddon(): GlassAddon | null {
  if (addon !== undefined) return addon;
  addon = null;
  const file = addonPath();
  if (!file || !existsSync(file)) return null;
  try {
    const module = { exports: {} as GlassAddon };
    process.dlopen(module, file);
    if (module.exports.supported()) addon = module.exports;
  } catch (error) {
    logger.error("window", "the glass addon failed to load", error);
  }
  return addon;
}

/** Liquid Glass behind the page (native/glass, macOS 26); before it, the sidebar's vibrancy. */
export function addWindowGlass(win: BrowserWindow): void {
  if (glassAddon()?.attach(win.getNativeWindowHandle())) return;
  win.setVibrancy("sidebar");
}

/** A frameless window's glass, rounded at its corners; before macOS 26, a popover's vibrancy. */
export function addPopoverGlass(win: BrowserWindow, cornerRadius: number): void {
  if (glassAddon()?.attach(win.getNativeWindowHandle(), cornerRadius)) return;
  win.setVibrancy("popover");
}
