/** Ported from T3 Code (github.com/pingdotgg/t3code at a107f8a07, apps/web/src/themePalette.ts; MIT, see THIRD_PARTY_NOTICES.md). */
import {
  FALLBACK_DARK_THEME_COLORS,
  FALLBACK_LIGHT_THEME_COLORS,
  OTTER_LIGHT_THEME_COLORS,
  OTTER_DARK_THEME_COLORS,
  THEME_COLOR_ROLES,
  getThemeColorsForAppearance as getThemeColorsForMode,
  type ThemeAppearance,
  type ThemeColorRole,
  type ThemeColors,
  type ThemeDefinition,
  type ThemeVariants,
} from "@otter/shared/themes";
import {
  formatOklchThemeColor,
  mixThemeRgbColors,
  parseThemeColor,
  parseThemeRgbColor,
  solveOklchLightness,
  themeContrastRatio,
  themeOklchToRgb,
  themeOklchToThemeColor,
  themeRelativeLuminance,
  themeRgbToOklch,
  themeRgbToThemeColor,
  toCanonicalThemeColor,
  type ThemeOklch,
  type ThemeRgbColor,
} from "./theme-color";

export { getThemeColorsForMode };

let standardLightThemeColors: ThemeColors | undefined;
let standardDarkThemeColors: ThemeColors | undefined;

export function getStandardThemeColors(appearance: ThemeAppearance): ThemeColors {
  if (appearance === "dark") {
    return (standardDarkThemeColors ??= decodeThemeColors(OTTER_DARK_THEME_COLORS));
  }
  return (standardLightThemeColors ??= decodeThemeColors(OTTER_LIGHT_THEME_COLORS));
}

const THEME_LIGHT_FOREGROUND: ThemeRgbColor = { r: 255, g: 250, b: 255 };
const THEME_DARK_FOREGROUND: ThemeRgbColor = { r: 36, g: 21, b: 35 };
const THEME_WHITE_FOREGROUND: ThemeRgbColor = { r: 255, g: 255, b: 255 };
const THEME_BLACK_FOREGROUND: ThemeRgbColor = { r: 0, g: 0, b: 0 };

const DEFAULT_ACCENT: ThemeRgbColor = { r: 168, g: 67, b: 112 };
const DEFAULT_CANVAS: Record<ThemeAppearance, ThemeRgbColor> = {
  dark: { r: 24, g: 15, b: 27 },
  light: { r: 250, g: 245, b: 250 },
};
const parseCanvas = (value: string, appearance: ThemeAppearance) =>
  parseThemeRgbColor(value, DEFAULT_CANVAS[appearance]);

const LUMINANCE_WHERE_BLACK_AND_WHITE_CONTRAST_EQUALLY = 0.179;
const appearanceOf = (background: ThemeRgbColor): ThemeAppearance =>
  themeRelativeLuminance(background) < LUMINANCE_WHERE_BLACK_AND_WHITE_CONTRAST_EQUALLY
    ? "dark"
    : "light";

function decodeThemeColors(colors: ThemeColors): ThemeColors {
  return Object.fromEntries(
    THEME_COLOR_ROLES.map((role) => {
      const color = toCanonicalThemeColor(colors[role]);
      if (!color) {
        throw new Error(
          `The color for "${role}" must be a literal CSS color such as oklch(0.62 0.2 280).`,
        );
      }
      return [role, color];
    }),
  ) as Record<ThemeColorRole, string>;
}

export function canonicalizeThemeDefinition(theme: ThemeDefinition): ThemeDefinition {
  return {
    ...theme,
    colors: decodeThemeColors(theme.colors),
    ...(theme.variants
      ? {
          variants: Object.fromEntries(
            Object.entries(theme.variants).map(([appearance, colors]) => [
              appearance,
              decodeThemeColors(colors),
            ]),
          ) as ThemeVariants,
        }
      : {}),
  };
}

const STANDARD_STATUS_COLORS = {
  light: {
    error: "#fb2c36",
    errorForeground: "#c10007",
    warning: "#fe9a00",
    warningForeground: "#bb4d00",
  },
  dark: {
    error: "#fb414a",
    errorForeground: "#ff6467",
    warning: "#fe9a00",
    warningForeground: "#ffb900",
  },
} as const;

function standardStatusColors(canvas: ThemeRgbColor): {
  error: string;
  errorForeground: string;
  errorSurface: string;
  warning: string;
  warningForeground: string;
  warningSurface: string;
} {
  const appearance = appearanceOf(canvas);
  const standard = STANDARD_STATUS_COLORS[appearance];
  const surfaceMix = appearance === "dark" ? 0.16 : 0.08;
  const surfaceOf = (value: string) =>
    mixThemeRgbColors(canvas, parseThemeRgbColor(value, canvas), surfaceMix);
  const readableOn = (foreground: string, surface: ThemeRgbColor) =>
    themeOklchToThemeColor(
      solveOklchLightness(
        themeRgbToOklch(parseThemeRgbColor(foreground, canvas)),
        surface,
        4.6,
        appearance === "dark" ? "lighter" : "darker",
      ),
    );
  const errorSurface = surfaceOf(standard.error);
  const warningSurface = surfaceOf(standard.warning);
  return {
    error: toCanonicalThemeColor(standard.error)!,
    errorForeground: readableOn(standard.errorForeground, errorSurface),
    errorSurface: themeRgbToThemeColor(errorSurface),
    warning: toCanonicalThemeColor(standard.warning)!,
    warningForeground: readableOn(standard.warningForeground, warningSurface),
    warningSurface: themeRgbToThemeColor(warningSurface),
  };
}

type Chroma = (palette: { accent: number; tint: number }) => number;
const tinted =
  (amount: number): Chroma =>
  ({ tint }) =>
    tint * amount;
const accented =
  (share: number, max: number): Chroma =>
  ({ accent }) =>
    Math.min(max, accent * share);

const VIVID_SURFACES = {
  toolbarBorder: { dark: 0.14, light: 0.1, chroma: accented(0.4, 0.08) },
  toolbarControl: { dark: 0.09, light: 0.05, chroma: tinted(1.3) },
  toolbarControlHover: { dark: 0.14, light: 0.09, chroma: tinted(1.6) },
  surface: { dark: 0.015, light: 0.015, chroma: tinted(1) },
  surfaceRaised: { dark: 0.05, light: 0.05, chroma: tinted(1) },
  surfaceOverlay: { dark: 0.075, light: 0.075, chroma: tinted(1) },
  border: { dark: 0.16, light: 0.12, chroma: accented(0.35, 0.07) },
  input: { dark: 0.21, light: 0.16, chroma: accented(0.4, 0.08) },
  secondary: { dark: 0.1, light: 0.06, chroma: accented(0.5, 0.09) },
  muted: { dark: 0.06, light: 0.04, chroma: accented(0.35, 0.06) },
  updateSurface: { dark: 0.14, light: 0.09, chroma: accented(0.55, 0.12) },
  accentSurface: { dark: 0.13, light: 0.08, chroma: accented(0.55, 0.11) },
  messageSurface: { dark: 0.16, light: 0.1, chroma: accented(0.6, 0.13) },
  codeBackground: { dark: 0.035, light: 0.035, chroma: tinted(0.8) },
  sidebar: { dark: 0.045, light: 0.045, chroma: tinted(1.4) },
  sidebarControlSurface: { dark: 0.1, light: 0.07, chroma: tinted(1.5) },
  sidebarRowHover: { dark: 0.08, light: 0.06, chroma: accented(0.45, 0.08) },
  sidebarRowActive: { dark: 0.12, light: 0.09, chroma: accented(0.55, 0.1) },
  sidebarRowSelected: { dark: 0.14, light: 0.1, chroma: accented(0.6, 0.11) },
  sidebarBorder: { dark: 0.17, light: 0.12, chroma: accented(0.4, 0.08) },
  terminalSelection: { dark: 0.18, light: 0.12, chroma: accented(0.55, 0.12) },
  terminalScrollbar: { dark: 0.22, light: 0.16, chroma: tinted(1) },
  terminalScrollbarHover: { dark: 0.3, light: 0.22, chroma: tinted(1) },
} satisfies Partial<Record<ThemeColorRole, Record<ThemeAppearance, number> & { chroma: Chroma }>>;
type VividSurfaceRole = keyof typeof VIVID_SURFACES;
const VIVID_SURFACE_ROLES = Object.keys(VIVID_SURFACES) as VividSurfaceRole[];

const VIVID_TONES = {
  dark: { step: 1, text: 0.95, readable: "lighter", action: 0.06, actionHover: 0.06 },
  light: { step: -1, text: 0.2, readable: "darker", action: -0.02, actionHover: -0.06 },
} as const;

export function createVividThemeColors(
  appearance: ThemeAppearance,
  backgroundValue: string,
  accentValue: string,
): ThemeColors {
  const canvasRgb = parseCanvas(backgroundValue, appearance);
  const accentRgb = parseThemeRgbColor(accentValue, DEFAULT_ACCENT);
  const canvas = themeRgbToOklch(canvasRgb);
  const accent = themeRgbToOklch(accentRgb);
  const canvasAppearance = appearanceOf(canvasRgb);
  const tone = VIVID_TONES[canvasAppearance];
  const hue = accent.C < 0.02 ? canvas.h : accent.h;
  const chroma = { accent: accent.C, tint: Math.min(0.045, Math.max(0.008, accent.C * 0.22)) };

  const surfaces = Object.fromEntries(
    VIVID_SURFACE_ROLES.map((role) => {
      const surface = VIVID_SURFACES[role];
      const lightness = canvas.L + tone.step * surface[canvasAppearance];
      const color: ThemeOklch = {
        L: Math.min(0.98, Math.max(0.05, lightness)),
        C: surface.chroma(chroma),
        h: hue,
      };
      return [role, color];
    }),
  ) as Record<VividSurfaceRole, ThemeOklch>;
  const surfaceColors = Object.fromEntries(
    VIVID_SURFACE_ROLES.map((role) => [role, themeOklchToThemeColor(surfaces[role])]),
  ) as Record<VividSurfaceRole, string>;

  const textBase: ThemeOklch = { L: tone.text, C: Math.min(0.035, accent.C * 0.25), h: hue };
  const textOn = (background: ThemeRgbColor, contrast: number) =>
    solveOklchLightness(textBase, background, contrast, tone.readable);
  const foregroundOn = (role: VividSurfaceRole) =>
    themeOklchToThemeColor(textOn(themeOklchToRgb(surfaces[role]), 4.6));
  const textRgb = themeOklchToRgb(textOn(canvasRgb, 7));
  const softTextOn = (role: VividSurfaceRole) =>
    themeRgbToThemeColor(readableThemeText(themeOklchToRgb(surfaces[role]), textRgb, 1, 4.6));

  const action: ThemeOklch = {
    L: Math.min(0.85, Math.max(0.35, accent.L + tone.action)),
    C: Math.max(accent.C * 0.9, 0.06),
    h: (hue + 50) % 360,
  };
  const actionRgb = themeOklchToRgb(action);

  const canvasColor = themeRgbToThemeColor(canvasRgb);
  const textColor = themeRgbToThemeColor(textRgb);
  const accentColor = themeRgbToThemeColor(accentRgb);
  const mutedTextColor = themeRgbToThemeColor(standardMutedThemeText(canvasRgb, textRgb));

  return {
    ...getDefaultThemeColors(appearance),
    ...standardStatusColors(canvasRgb),
    ...surfaceColors,
    canvas: canvasColor,
    chrome: canvasColor,
    toolbar: canvasColor,
    toolbarForeground: textColor,
    toolbarControlForeground: textColor,
    text: textColor,
    textMuted: mutedTextColor,
    focus: accentColor,
    accent: accentColor,
    accentForeground: themeRgbToThemeColor(readableThemeForeground(accentRgb)),
    secondaryForeground: foregroundOn("secondary"),
    mutedForeground: softTextOn("muted"),
    placeholder: softTextOn("surfaceRaised"),
    secondaryLabel: mutedTextColor,
    iconMuted: mutedTextColor,
    update: accentColor,
    updateForeground: foregroundOn("updateSurface"),
    accentSurfaceForeground: foregroundOn("accentSurface"),
    messageForeground: foregroundOn("messageSurface"),
    messageAction: themeRgbToThemeColor(actionRgb),
    messageActionForeground: themeRgbToThemeColor(readableThemeForeground(actionRgb)),
    messageActionHover: themeOklchToThemeColor({ ...action, L: action.L + tone.actionHover }),
    codeForeground: textColor,
    sidebarForeground: foregroundOn("sidebar"),
    sidebarMutedForeground: themeRgbToThemeColor(
      standardMutedThemeText(themeOklchToRgb(surfaces.sidebar), textRgb),
    ),
    terminalBackground: canvasColor,
    terminalForeground: textColor,
    terminalCursor: accentColor,
  };
}

function readableThemeForeground(background: ThemeRgbColor): ThemeRgbColor {
  const lightContrast = themeContrastRatio(background, THEME_LIGHT_FOREGROUND);
  const darkContrast = themeContrastRatio(background, THEME_DARK_FOREGROUND);
  if (Math.max(lightContrast, darkContrast) >= 4.5) {
    return lightContrast >= darkContrast ? THEME_LIGHT_FOREGROUND : THEME_DARK_FOREGROUND;
  }

  return themeContrastRatio(background, THEME_WHITE_FOREGROUND) >=
    themeContrastRatio(background, THEME_BLACK_FOREGROUND)
    ? THEME_WHITE_FOREGROUND
    : THEME_BLACK_FOREGROUND;
}

function readableThemeText(
  background: ThemeRgbColor,
  foreground: ThemeRgbColor,
  amount: number,
  minimumRatio: number,
): ThemeRgbColor {
  const softened = mixThemeRgbColors(foreground, background, amount);
  if (themeContrastRatio(softened, background) >= minimumRatio) return softened;

  let readable = foreground;
  let lowerAmount = 0;
  let upperAmount = amount;
  for (let index = 0; index < 12; index += 1) {
    const candidateAmount = (lowerAmount + upperAmount) / 2;
    const candidate = mixThemeRgbColors(foreground, background, candidateAmount);
    if (themeContrastRatio(candidate, background) >= minimumRatio) {
      readable = candidate;
      lowerAmount = candidateAmount;
    } else {
      upperAmount = candidateAmount;
    }
  }
  return readable;
}

const MUTED_CONTRAST_OF_STANDARD_PALETTES = { light: 4.705, dark: 5.082 };

function standardMutedThemeText(
  background: ThemeRgbColor,
  foreground: ThemeRgbColor,
): ThemeRgbColor {
  const contrast = MUTED_CONTRAST_OF_STANDARD_PALETTES[appearanceOf(background)];
  return readableThemeText(background, foreground, 1, contrast);
}

export function getDefaultThemeColors(appearance: ThemeAppearance): ThemeColors {
  return appearance === "dark" ? FALLBACK_DARK_THEME_COLORS : FALLBACK_LIGHT_THEME_COLORS;
}

type PickedColor = {
  color: ThemeOklch;
  alpha: number;
  colors: ThemeColors;
  canvas: ThemeRgbColor;
  shown: ThemeRgbColor;
};

const pickedOn = ({ color, alpha }: PickedColor, background: ThemeRgbColor) =>
  mixThemeRgbColors(background, themeOklchToRgb(color), alpha);

const readableToneOn = ({ color }: PickedColor, background: ThemeRgbColor) =>
  themeOklchToThemeColor(
    solveOklchLightness(
      color,
      background,
      4.6,
      appearanceOf(background) === "dark" ? "lighter" : "darker",
    ),
  );

function tintedNotice(picked: PickedColor, tint: Record<ThemeAppearance, number>) {
  const surface = mixThemeRgbColors(picked.canvas, picked.shown, tint[appearanceOf(picked.canvas)]);
  return { foreground: readableToneOn(picked, surface), surface: themeRgbToThemeColor(surface) };
}

const STATUS_TINT = { dark: 0.16, light: 0.08 };
const UPDATE_TINT = { dark: 0.32, light: 0.16 };

const ROLES_WITH_THE_SAME_COLOR: Partial<Record<ThemeColorRole, ThemeColorRole[]>> = {
  canvas: ["chrome", "toolbar"],
  text: ["toolbarForeground", "toolbarControlForeground"],
  mutedForeground: [
    "textMuted",
    "placeholder",
    "secondaryLabel",
    "iconMuted",
    "sidebarMutedForeground",
  ],
  border: ["toolbarBorder", "sidebarBorder"],
  secondary: ["muted", "toolbarControl"],
  accentSurface: ["toolbarControlHover"],
  accent: ["focus", "update", "terminalCursor"],
};

const FOREGROUND_ROLES: Partial<Record<ThemeColorRole, ThemeColorRole>> = {
  secondary: "secondaryForeground",
  accentSurface: "accentSurfaceForeground",
  accent: "accentForeground",
  messageAction: "messageActionForeground",
  messageSurface: "messageForeground",
  codeBackground: "codeForeground",
  sidebar: "sidebarForeground",
  terminalBackground: "terminalForeground",
};

const DERIVED_COLORS: Partial<
  Record<ThemeColorRole, (picked: PickedColor) => Partial<ThemeColors>>
> = {
  accent(picked) {
    const { foreground, surface } = tintedNotice(picked, UPDATE_TINT);
    return { updateForeground: foreground, updateSurface: surface };
  },
  error(picked) {
    const { foreground, surface } = tintedNotice(picked, STATUS_TINT);
    return { errorForeground: foreground, errorSurface: surface };
  },
  warning(picked) {
    const { foreground, surface } = tintedNotice(picked, STATUS_TINT);
    return { warningForeground: foreground, warningSurface: surface };
  },
  messageAction({ color, alpha, shown }) {
    const foreground = readableThemeForeground(shown);
    const lightForeground =
      foreground === THEME_LIGHT_FOREGROUND || foreground === THEME_WHITE_FOREGROUND;
    const awayFromForeground = lightForeground ? THEME_BLACK_FOREGROUND : THEME_WHITE_FOREGROUND;
    const hover = mixThemeRgbColors(themeOklchToRgb(color), awayFromForeground, 0.12);
    return { messageActionHover: formatOklchThemeColor(themeRgbToOklch(hover), alpha) };
  },
  sidebarRowSelected(picked) {
    const sidebar = parseThemeRgbColor(picked.colors.sidebar, picked.canvas);
    const shown = pickedOn(picked, sidebar);
    return {
      sidebarRowHover: themeRgbToThemeColor(mixThemeRgbColors(sidebar, shown, 0.5)),
      sidebarRowActive: themeRgbToThemeColor(mixThemeRgbColors(sidebar, shown, 0.8)),
    };
  },
  terminalBackground({ colors, shown }) {
    const accent = parseThemeRgbColor(colors.accent, DEFAULT_ACCENT);
    const foreground = readableThemeForeground(shown);
    const mix =
      appearanceOf(shown) === "dark"
        ? { selection: 0.35, scrollbar: 0.42, scrollbarHover: 0.55 }
        : { selection: 0.18, scrollbar: 0.22, scrollbarHover: 0.32 };
    const toward = (color: ThemeRgbColor, amount: number) =>
      themeRgbToThemeColor(mixThemeRgbColors(shown, color, amount));
    return {
      terminalSelection: toward(accent, mix.selection),
      terminalScrollbar: toward(foreground, mix.scrollbar),
      terminalScrollbarHover: toward(foreground, mix.scrollbarHover),
    };
  },
};

export function updateThemeColorFamily(
  appearance: ThemeAppearance,
  colors: ThemeColors,
  role: ThemeColorRole,
  value: string,
): ThemeColors {
  const parsed = parseThemeColor(value);
  if (!parsed) return { ...colors, [role]: value };
  const { color, alpha } = parsed;
  const normalized = formatOklchThemeColor(color, alpha);
  const canvas = parseCanvas(colors.canvas, appearance);
  const picked: PickedColor = {
    color,
    alpha,
    colors,
    canvas,
    shown: mixThemeRgbColors(canvas, themeOklchToRgb(color), alpha),
  };
  const updated: Record<ThemeColorRole, string> = { ...colors, [role]: normalized };
  for (const same of ROLES_WITH_THE_SAME_COLOR[role] ?? []) updated[same] = normalized;
  const foregroundRole = FOREGROUND_ROLES[role];
  if (foregroundRole) {
    updated[foregroundRole] = themeRgbToThemeColor(readableThemeForeground(picked.shown));
  }
  return { ...updated, ...DERIVED_COLORS[role]?.(picked) };
}

export function singleAppearanceOf(theme: ThemeDefinition): ThemeAppearance | null {
  const modes = getThemeModes(theme);
  return modes.length === 1 ? modes[0]! : null;
}

export function getThemeModes(theme: ThemeDefinition): ReadonlyArray<ThemeAppearance> {
  return (["light", "dark"] as const).filter((mode) => getThemeColorsForMode(theme, mode) !== null);
}
