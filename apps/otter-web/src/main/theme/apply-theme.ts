import type { ThemeSource } from "@otter/contracts";
import { setSyncedPreference } from "@otter/client/preferences";
import { useSyncExternalStore } from "react";
import {
  APP_THEMES,
  OTTER_THEME,
  getThemeColorsForAppearance,
  type ThemeAppearance,
  type ThemeColorRole,
  type ThemeColors,
  type ThemeDefinition,
  type ThemeDesign,
} from "@otter/shared/themes";
import { getCustomThemes, subscribeToCustomThemes } from "./custom-themes";

export const DEFAULT_THEME_ID = OTTER_THEME.id;
const STORAGE_KEY = "otter:theme";
const CHANGE_EVENT = "otter:theme-change";

function findTheme(id: string): ThemeDefinition | undefined {
  return APP_THEMES.find((t) => t.id === id) ?? getCustomThemes().find((t) => t.id === id);
}

export function useAppThemes(): ReadonlyArray<ThemeDefinition> {
  const custom = useSyncExternalStore(subscribeToCustomThemes, getCustomThemes);
  return [...APP_THEMES, ...custom];
}

export function selectedTheme(): ThemeDefinition {
  return findTheme(localStorage.getItem(STORAGE_KEY) ?? DEFAULT_THEME_ID) ?? OTTER_THEME;
}

export function setThemeChoice(themeId: string): void {
  setSyncedPreference(STORAGE_KEY, themeId);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/**
 * System, Light or Dark, here and with the account. The choice is stored
 * before the window's appearance flips: `appearance()` reads it, and the
 * media query's change can fire before the native call returns.
 */
export async function setColorScheme(scheme: ThemeSource): Promise<void> {
  setSyncedPreference("otter:theme-source", scheme);
  await window.desktopBridge.nativeTheme.setThemeSource(scheme);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/**
 * The built-in palettes carry opaque, fairly strong structure colors (borders,
 * row highlights, raised surfaces) — several steps above their canvas, where
 * the stock palette keeps those a hair off the background. Blend each back
 * toward the surface it sits on so themes keep their hue but match the stock
 * palette's quiet contrast. Text and accent roles are left as designed.
 */
function softenColor(color: string, over: string, keep: number): string {
  return `color-mix(in oklab, ${color} ${keep}%, ${over})`;
}

const VARIABLES: ReadonlyArray<
  readonly [variable: string, role: ThemeColorRole, soften?: readonly [ThemeColorRole, number]]
> = [
  ["--canvas", "canvas"],
  ["--app-chrome-background", "chrome"],
  ["--foreground", "text"],
  ["--card", "surface", ["canvas", 60]],
  ["--card-foreground", "text"],
  ["--popover", "surfaceOverlay"],
  ["--popover-foreground", "text"],
  ["--surface-raised", "surfaceRaised", ["canvas", 45]],
  ["--chat-composer-surface", "surfaceRaised", ["canvas", 45]],
  ["--primary", "messageAction"],
  ["--primary-foreground", "messageActionForeground"],
  ["--secondary", "secondary", ["canvas", 55]],
  ["--secondary-foreground", "secondaryForeground"],
  ["--muted", "muted", ["canvas", 55]],
  ["--muted-foreground", "mutedForeground"],
  ["--placeholder", "placeholder"],
  ["--secondary-label", "secondaryLabel"],
  ["--icon-muted", "iconMuted"],
  ["--accent-surface", "accentSurface", ["canvas", 45]],
  ["--accent-surface-foreground", "accentSurfaceForeground"],
  ["--message-surface", "messageSurface", ["canvas", 70]],
  ["--message-foreground", "messageForeground"],
  ["--error", "error"],
  ["--error-foreground", "errorForeground"],
  ["--error-surface", "errorSurface"],
  ["--destructive", "error"],
  ["--destructive-foreground", "errorForeground"],
  ["--warning", "warning"],
  ["--warning-foreground", "warningForeground"],
  ["--warning-surface", "warningSurface"],
  ["--border", "border", ["canvas", 35]],
  ["--input", "input", ["canvas", 50]],
  ["--ring", "focus"],
  ["--sidebar-surface", "sidebar"],
  ["--sidebar-foreground", "sidebarForeground"],
  ["--sidebar-muted-foreground", "sidebarMutedForeground"],
  ["--sidebar-control-surface", "sidebarControlSurface", ["sidebar", 50]],
  ["--sidebar-row-hover", "sidebarRowHover", ["sidebar", 45]],
  ["--sidebar-row-active", "sidebarRowActive", ["sidebar", 50]],
  ["--sidebar-row-selected", "sidebarRowSelected", ["sidebar", 50]],
  ["--sidebar-line", "sidebarBorder", ["sidebar", 30]],
  ["--code-background", "codeBackground", ["canvas", 60]],
  ["--code-foreground", "codeForeground"],
];

function cssVariables(c: ThemeColors, exact: boolean): string {
  return VARIABLES.map(([variable, role, soften]) => {
    const value = soften && !exact ? softenColor(c[role], c[soften[0]], soften[1]) : c[role];
    return `  ${variable}: ${value};`;
  }).join("\n");
}

export function themeRoleVariables(role: ThemeColorRole): ReadonlyArray<string> {
  return VARIABLES.filter(([, r]) => r === role).map(([variable]) => variable);
}

const STYLE_ID = "otter-app-theme";

export function appearance(): ThemeAppearance {
  const chosen = localStorage.getItem("otter:theme-source");
  if (chosen === "light" || chosen === "dark") return chosen;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

let previewId: string | null = null;

let draft: { colors: ThemeColors; appearance: ThemeAppearance } | null = null;

export function applyThemeColorPreview(colors: ThemeColors, appearance: ThemeAppearance): void {
  draft = { colors, appearance };
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function refreshTheme(): void {
  draft = null;
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function currentTheme(): ThemeDefinition {
  return (previewId && findTheme(previewId)) || selectedTheme();
}

export function previewTheme(themeId: string | null): void {
  if (previewId === themeId) return;
  previewId = themeId;
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

let settleFrame = 0;

/**
 * Switching themes repaints everything in one frame: without this, elements
 * with color transitions fade at their own pace while the rest snap.
 */
function withoutTransitions(root: HTMLElement): void {
  root.setAttribute("data-theme-switching", "");
  cancelAnimationFrame(settleFrame);
  settleFrame = requestAnimationFrame(() => {
    settleFrame = requestAnimationFrame(() => root.removeAttribute("data-theme-switching"));
  });
}

export function applyAppTheme(): void {
  const theme = currentTheme();
  const themeId = draft ? "__preview" : theme.id;
  const requested = appearance();
  const palette = getThemeColorsForAppearance(theme, requested);
  // A single-palette import keeps its own colors and matching dark-mode styles.
  const mode = draft?.appearance ?? (palette ? requested : theme.appearance);
  const colors = draft?.colors ?? palette ?? theme.colors;
  const exact = draft !== null || !APP_THEMES.includes(theme) || (theme.exact ?? false);
  const design = draft ? undefined : theme.design;

  const root = document.documentElement;
  withoutTransitions(root);
  root.classList.toggle("dark", mode === "dark");
  if (design) root.setAttribute("data-design", design);
  else root.removeAttribute("data-design");
  let style = document.getElementById(STYLE_ID);
  // A theme with a design is painted whole by its tokens.css block.
  if (themeId === DEFAULT_THEME_ID || design) {
    root.removeAttribute("data-theme-id");
    style?.remove();
    return;
  }
  root.setAttribute("data-theme-id", themeId);
  if (!style) {
    style = document.createElement("style");
    style.id = STYLE_ID;
  }
  style.textContent = `html[data-theme-id],\nhtml[data-theme-id] [data-app-sidebar] {\n${cssVariables(colors, exact)}\n}`;
  document.head.appendChild(style);
}

function subscribeToTheme(update: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === "otter:theme-source") update();
  };
  window.addEventListener(CHANGE_EVENT, update);
  window.addEventListener("storage", onStorage);
  const unsubscribe = subscribeToCustomThemes(update);
  return () => {
    window.removeEventListener(CHANGE_EVENT, update);
    window.removeEventListener("storage", onStorage);
    unsubscribe();
  };
}

export function startAppTheme(): () => void {
  applyAppTheme();
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  mq.addEventListener("change", applyAppTheme);
  const unsubscribe = subscribeToTheme(applyAppTheme);
  return () => {
    mq.removeEventListener("change", applyAppTheme);
    unsubscribe();
  };
}

function isMonochrome(): boolean {
  if (draft) return true;
  const theme = currentTheme();
  return !APP_THEMES.includes(theme) || (theme.monochrome ?? false);
}

export function useMonochromeTheme(): boolean {
  return useSyncExternalStore(subscribeToTheme, isMonochrome);
}

function currentDesign(): ThemeDesign | undefined {
  if (draft) return undefined;
  return currentTheme().design;
}

export function useThemeDesign(): ThemeDesign | undefined {
  return useSyncExternalStore(subscribeToTheme, currentDesign);
}

export function useSelectedTheme(): ThemeDefinition {
  return useSyncExternalStore(subscribeToTheme, selectedTheme);
}
