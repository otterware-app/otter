/** From T3 Code (github.com/pingdotgg/t3code, apps/web/src/vscodeThemeImport.ts; MIT, see THIRD_PARTY_NOTICES.md). */
import type { ThemeAppearance, ThemeColorRole, ThemeDefinition } from "@otter/shared/themes";
import { themeColorToHex } from "./theme-color";
import { createVividThemeColors, getThemeModes } from "./theme-palette";
import { parseThemeFile, THEME_FILE_VERSION } from "./theme-files";

/**
 * Best-effort import of a VS Code color theme (`*-color-theme.json`).
 *
 * VS Code themes describe editor chrome, not an app palette: they carry a few
 * hundred workbench keys, leave most of them unset, and freely use 8-digit
 * hex with alpha for overlays. So the conversion derives a complete, contrast
 * -solved palette from the theme's editor background and accent, then layers
 * the workbench colors it did specify on top. Anything the file omits keeps
 * the derived value instead of falling back to an unrelated palette.
 */

type VsCodeRgba = { r: number; g: number; b: number; a: number };
type VsCodeRgb = { r: number; g: number; b: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function decodeGamma(value: number): number {
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function encodeGamma(value: number): number {
  const clamped = Math.max(0, Math.min(1, value));
  return clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * clamped ** (1 / 2.4) - 0.055;
}

function parseColorFunction(value: string): VsCodeRgba | null {
  const match = /^color\(\s*(display-p3|srgb)\s+([^)]+)\)$/i.exec(value);
  if (!match) return null;
  const [space, body] = [match[1]!.toLowerCase(), match[2]!];
  const [channelPart, alphaPart] = body.split("/");
  const channels = channelPart!
    .trim()
    .split(/\s+/)
    .map((part) => (part.endsWith("%") ? Number.parseFloat(part) / 100 : Number.parseFloat(part)));
  if (channels.length !== 3 || channels.some((channel) => !Number.isFinite(channel))) return null;
  const alphaRaw = alphaPart?.trim();
  const alpha =
    alphaRaw === undefined
      ? 1
      : alphaRaw.endsWith("%")
        ? Number.parseFloat(alphaRaw) / 100
        : Number.parseFloat(alphaRaw);
  if (!Number.isFinite(alpha)) return null;

  const [red, green, blue] = channels as [number, number, number];
  if (space === "srgb") {
    return { r: red * 255, g: green * 255, b: blue * 255, a: Math.max(0, Math.min(1, alpha)) };
  }
  const [linearRed, linearGreen, linearBlue] = [red, green, blue].map(decodeGamma) as [
    number,
    number,
    number,
  ];
  const srgb = [
    1.2249401762805 * linearRed - 0.2249401762805 * linearGreen,
    -0.042056961239 * linearRed + 1.042056961239 * linearGreen,
    -0.0196375547643 * linearRed - 0.0786360655012 * linearGreen + 1.0982736202656 * linearBlue,
  ].map((channel) => encodeGamma(channel) * 255) as [number, number, number];
  return { r: srgb[0], g: srgb[1], b: srgb[2], a: Math.max(0, Math.min(1, alpha)) };
}

function parseVsCodeColor(value: unknown): VsCodeRgba | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.startsWith("color(")) return parseColorFunction(trimmed);
  const hex = trimmed.replace(/^#/, "");
  if (!/^(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(hex)) return null;
  const expand = (part: string) =>
    part.length === 1 ? Number.parseInt(part + part, 16) : Number.parseInt(part, 16);
  if (hex.length <= 4) {
    return {
      r: expand(hex[0]!),
      g: expand(hex[1]!),
      b: expand(hex[2]!),
      a: hex.length === 4 ? expand(hex[3]!) / 255 : 1,
    };
  }
  return {
    r: Number.parseInt(hex.slice(0, 2), 16),
    g: Number.parseInt(hex.slice(2, 4), 16),
    b: Number.parseInt(hex.slice(4, 6), 16),
    a: hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1,
  };
}

function toHex(color: VsCodeRgb): string {
  const channel = (value: number) =>
    Math.max(0, Math.min(255, Math.round(value)))
      .toString(16)
      .padStart(2, "0");
  return `#${channel(color.r)}${channel(color.g)}${channel(color.b)}`;
}

/** Overlays are semi-transparent in VS Code; our roles are opaque, so they are
 *  composited onto whatever surface they sit on. */
function flattenOver(color: VsCodeRgba, base: VsCodeRgb): string {
  if (color.a >= 1) return toHex(color);
  return toHex({
    r: color.r * color.a + base.r * (1 - color.a),
    g: color.g * color.a + base.g * (1 - color.a),
    b: color.b * color.a + base.b * (1 - color.a),
  });
}

function relativeLuminance(color: VsCodeRgb): number {
  const channel = (value: number) => {
    const ratio = value / 255;
    return ratio <= 0.03928 ? ratio / 12.92 : ((ratio + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

function contrastRatio(first: VsCodeRgb, second: VsCodeRgb): number {
  const a = relativeLuminance(first);
  const b = relativeLuminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

function hexToRgb(value: string): VsCodeRgb {
  return parseVsCodeColor(themeColorToHex(value) ?? value) ?? { r: 0, g: 0, b: 0, a: 1 };
}

/**
 * A VS Code theme is recognised by its workbench colors: the keys are dotted
 * paths (`editor.background`), which our own files never use.
 */
export function isVsCodeThemeFile(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.version === THEME_FILE_VERSION) return false;
  const hasWorkbenchColors =
    isRecord(value.colors) && Object.keys(value.colors).some((key) => key.includes("."));
  return hasWorkbenchColors || Array.isArray(value.tokenColors);
}

function resolveAppearance(value: Record<string, unknown>, canvas: VsCodeRgb): ThemeAppearance {
  const type = typeof value.type === "string" ? value.type.toLowerCase() : null;
  if (type === "light" || type === "hc-light") return "light";
  if (type === "dark" || type === "hc-black") return "dark";
  return relativeLuminance(canvas) < 0.179 ? "dark" : "light";
}

export function humanizeThemeName(raw: string): string {
  const trimmed = raw.trim();
  if (/\s/.test(trimmed) || !/[-_.]/.test(trimmed)) return trimmed;
  return trimmed
    .split(/[-_.]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

function resolveName(value: Record<string, unknown>): string {
  // Judge candidates by their humanized form: a displayName of "---"
  // humanizes to nothing and must fall through to the name.
  for (const candidate of [value.displayName, value.name]) {
    if (typeof candidate !== "string") continue;
    const humanized = humanizeThemeName(candidate);
    if (humanized.length > 0) return humanized.slice(0, 48);
  }
  return "VS Code theme";
}

function workbenchColors(value: unknown) {
  const colors = isRecord(value) ? value : {};
  const pick = (keys: ReadonlyArray<string>): VsCodeRgba | null => {
    for (const key of keys) {
      const parsed = parseVsCodeColor(colors[key]);
      if (parsed) return parsed;
    }
    return null;
  };
  const solidOver = (base: VsCodeRgb, keys: ReadonlyArray<string>): string | null => {
    const parsed = pick(keys);
    return parsed ? flattenOver(parsed, base) : null;
  };
  const readableOn = (surface: string, fallback: string, keys: ReadonlyArray<string>): string => {
    const surfaceRgb = hexToRgb(surface);
    const isReadable = (candidate: string) => contrastRatio(hexToRgb(candidate), surfaceRgb) >= 4.5;
    const specified = solidOver(surfaceRgb, keys);
    if (specified && isReadable(specified)) return specified;
    if (isReadable(fallback)) return fallback;
    return relativeLuminance(surfaceRgb) < 0.179 ? "#ffffff" : "#000000";
  };
  return { pick, solidOver, readableOn };
}

const ACCENT_KEYS = [
  "focusBorder",
  "button.background",
  "textLink.foreground",
  "activityBarBadge.background",
  "progressBar.background",
  "badge.background",
];

type Backdrop = "canvas" | "sidebar" | "terminal";
type WorkbenchSource = { role: ThemeColorRole; over: Backdrop; keys: ReadonlyArray<string> };

const FILL_SOURCES: ReadonlyArray<WorkbenchSource> = [
  { role: "surface", over: "canvas", keys: ["editorWidget.background"] },
  {
    role: "surfaceRaised",
    over: "canvas",
    keys: ["editorWidget.background", "dropdown.background"],
  },
  {
    role: "surfaceOverlay",
    over: "canvas",
    keys: ["menu.background", "quickInput.background", "dropdown.background"],
  },
  {
    role: "border",
    over: "canvas",
    keys: ["panel.border", "editorGroup.border", "contrastBorder"],
  },
  { role: "input", over: "canvas", keys: ["input.border", "dropdown.border"] },
  {
    role: "accentSurface",
    over: "canvas",
    keys: ["list.activeSelectionBackground", "list.hoverBackground"],
  },
  { role: "codeBackground", over: "canvas", keys: ["textCodeBlock.background"] },
  { role: "sidebarBorder", over: "sidebar", keys: ["sideBar.border"] },
  { role: "sidebarRowHover", over: "sidebar", keys: ["list.hoverBackground"] },
  {
    role: "sidebarRowActive",
    over: "sidebar",
    keys: ["list.inactiveSelectionBackground", "list.hoverBackground"],
  },
  { role: "sidebarRowSelected", over: "sidebar", keys: ["list.activeSelectionBackground"] },
  {
    role: "terminalCursor",
    over: "terminal",
    keys: ["terminalCursor.foreground", "editorCursor.foreground"],
  },
  {
    role: "terminalSelection",
    over: "terminal",
    keys: ["terminal.selectionBackground", "editor.selectionBackground"],
  },
  { role: "terminalScrollbar", over: "terminal", keys: ["scrollbarSlider.background"] },
];

const FOREGROUND_SOURCES: ReadonlyArray<WorkbenchSource> = [
  { role: "text", over: "canvas", keys: ["editor.foreground", "foreground"] },
  { role: "textMuted", over: "canvas", keys: ["descriptionForeground", "disabledForeground"] },
  { role: "placeholder", over: "canvas", keys: ["input.placeholderForeground"] },
  { role: "error", over: "canvas", keys: ["editorError.foreground", "errorForeground"] },
  { role: "warning", over: "canvas", keys: ["editorWarning.foreground"] },
  { role: "sidebarForeground", over: "sidebar", keys: ["sideBar.foreground"] },
  { role: "terminalForeground", over: "terminal", keys: ["terminal.foreground"] },
];

export function parseVsCodeThemeFile(value: unknown): ThemeDefinition {
  if (!isRecord(value)) throw new Error("Theme files must contain a JSON object.");
  const { pick, solidOver, readableOn } = workbenchColors(value.colors);

  const canvas = pick(["editor.background", "editorPane.background"]);
  if (!canvas) {
    throw new Error(
      'That VS Code theme has no "editor.background" color, so there is nothing to build a palette from.',
    );
  }
  const appearance = resolveAppearance(value, canvas);
  const canvasHex = toHex(canvas);
  const accent = pick(ACCENT_KEYS);

  const neutralAccentHex = accent ? flattenOver({ ...accent, a: 0.2 }, canvas) : canvasHex;
  const derived = createVividThemeColors(appearance, canvasHex, neutralAccentHex);

  const sidebar =
    solidOver(canvas, ["sideBar.background", "activityBar.background"]) ?? derived.sidebar;
  const terminal =
    solidOver(canvas, ["terminal.background", "panel.background"]) ?? derived.terminalBackground;
  const backdrops: Record<Backdrop, { color: string; rgb: VsCodeRgb }> = {
    canvas: { color: canvasHex, rgb: canvas },
    sidebar: { color: sidebar, rgb: hexToRgb(sidebar) },
    terminal: { color: terminal, rgb: hexToRgb(terminal) },
  };

  const accentRoles = (accentHex: string): Partial<Record<ThemeColorRole, string>> => {
    const action = solidOver(canvas, ["button.background"]) ?? accentHex;
    const buttonTextOn = (surface: string, fallback: string) =>
      readableOn(surface, fallback, ["button.foreground"]);
    return {
      accent: accentHex,
      focus: accentHex,
      accentForeground: buttonTextOn(accentHex, derived.accentForeground),
      messageAction: action,
      messageActionForeground: buttonTextOn(action, derived.messageActionForeground),
    };
  };

  const colors: Record<ThemeColorRole, string> = {
    ...derived,
    canvas: canvasHex,
    sidebar,
    terminalBackground: terminal,
  };
  for (const { role, over, keys } of FILL_SOURCES) {
    colors[role] = solidOver(backdrops[over].rgb, keys) ?? derived[role];
  }
  for (const { role, over, keys } of FOREGROUND_SOURCES) {
    colors[role] = readableOn(backdrops[over].color, derived[role], keys);
  }
  if (accent) Object.assign(colors, accentRoles(flattenOver(accent, canvas)));

  return parseThemeFile({
    version: THEME_FILE_VERSION,
    name: resolveName(value),
    appearance,
    colors,
  });
}

export function pairVsCodeThemes(
  themes: ReadonlyArray<ThemeDefinition>,
  options?: {
    pairedId?: (light: ThemeDefinition, dark: ThemeDefinition) => string;
  },
): ReadonlyArray<ThemeDefinition> {
  const stripAppearance = (label: string) =>
    label
      .replace(/\b(?:light|dark)\b/gi, " ")
      .replace(/\s+/g, " ")
      .trim();

  type Group = { light: ThemeDefinition[]; dark: ThemeDefinition[]; order: number };
  const groups = new Map<string, Group>();
  const passthrough: Array<{ theme: ThemeDefinition; order: number }> = [];
  themes.forEach((theme, order) => {
    const key = stripAppearance(theme.label);
    if (getThemeModes(theme).length !== 1 || key === theme.label || key.length === 0) {
      passthrough.push({ theme, order });
      return;
    }
    const group = groups.get(key) ?? { light: [], dark: [], order };
    group[theme.appearance].push(theme);
    groups.set(key, group);
  });

  const paired: Array<{ theme: ThemeDefinition; order: number }> = [];
  for (const [key, group] of groups) {
    if (group.light.length === 1 && group.dark.length === 1) {
      try {
        paired.push({
          order: group.order,
          theme: parseThemeFile({
            version: THEME_FILE_VERSION,
            ...(options?.pairedId ? { id: options.pairedId(group.light[0]!, group.dark[0]!) } : {}),
            name: key,
            appearance: "light",
            colors: group.light[0]!.colors,
            variants: { dark: group.dark[0]!.colors },
          }),
        });
        continue;
      } catch {
        // Fall through to the individual themes below.
      }
    }
    for (const theme of [...group.light, ...group.dark]) {
      paired.push({ theme, order: group.order });
    }
  }

  return [...passthrough, ...paired].sort((a, b) => a.order - b.order).map((entry) => entry.theme);
}

export function resolveThemeLabelCollisions(
  entries: ReadonlyArray<{ theme: ThemeDefinition; sourceName?: string | undefined }>,
): ReadonlyArray<ThemeDefinition> {
  const rename = (theme: ThemeDefinition, name: string): ThemeDefinition | null => {
    try {
      return parseThemeFile({
        version: THEME_FILE_VERSION,
        name: name.slice(0, 48),
        appearance: theme.appearance,
        colors: theme.colors,
        ...(theme.variants ? { variants: theme.variants } : {}),
        ...(theme.managed ? { managed: true } : {}),
      });
    } catch {
      return null;
    }
  };

  const counts = new Map<string, number>();
  for (const entry of entries) {
    counts.set(entry.theme.id, (counts.get(entry.theme.id) ?? 0) + 1);
  }
  const relabelled = entries.map(({ theme, sourceName }) => {
    if ((counts.get(theme.id) ?? 0) < 2) return theme;
    const stem = sourceName?.replace(/\.[^.]+$/, "");
    const fromFile = stem ? humanizeThemeName(stem) : null;
    const renamed =
      fromFile && fromFile.toLowerCase() !== theme.label.toLowerCase()
        ? rename(theme, fromFile)
        : null;
    return renamed ?? theme;
  });

  const seen = new Set<string>();
  return relabelled.map((theme) => {
    if (!seen.has(theme.id)) {
      seen.add(theme.id);
      return theme;
    }
    for (let suffix = 2; suffix < 100; suffix += 1) {
      const candidate = rename(theme, `${theme.label} ${suffix}`);
      if (candidate && !seen.has(candidate.id)) {
        seen.add(candidate.id);
        return candidate;
      }
    }
    return theme;
  });
}
