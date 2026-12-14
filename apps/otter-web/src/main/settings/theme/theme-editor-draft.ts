/** Ported from T3 Code (github.com/pingdotgg/t3code at a107f8a07, apps/web/src/components/settings/ThemeEditorPanel.tsx; MIT, see THIRD_PARTY_NOTICES.md). */
import type {
  ThemeAppearance,
  ThemeColorRole,
  ThemeColors,
  ThemeDefinition,
} from "@otter/shared/themes";
import { isThemeColor } from "../../theme/theme-color";
import {
  createVividThemeColors,
  getStandardThemeColors,
  getThemeColorsForMode,
  getThemeModes,
  singleAppearanceOf,
  updateThemeColorFamily,
} from "../../theme/theme-palette";
import { SIMPLE_ROLES } from "./theme-editor-roles";

export type ThemeDraft = {
  name: string;
  appearance: ThemeAppearance;
  singleAppearance: ThemeAppearance | null;
  advanced: boolean;
  colors: Record<ThemeAppearance, ThemeColors>;
  guidedChanges: Record<ThemeAppearance, boolean>;
  regenerateOnGuide: boolean;
};

export function createThemeDraft(
  initialAppearance: ThemeAppearance,
  editingTheme: ThemeDefinition | null,
  seedTheme?: ThemeDefinition | null,
  seedName?: string,
): ThemeDraft {
  const source = editingTheme ?? seedTheme;
  const colors = {
    light: { ...getStandardThemeColors("light") },
    dark: { ...getStandardThemeColors("dark") },
  };
  if (source) {
    colors[source.appearance] = { ...source.colors };
    for (const mode of ["light", "dark"] as const) {
      const variant = source.variants?.[mode];
      if (variant) colors[mode] = { ...variant };
    }
  }
  // An import or a hand-tuned palette must stay intact until the user chooses guided colors.
  const advanced = !!source && source.managed !== true;
  return {
    singleAppearance: source ? singleAppearanceOf(source) : null,
    name: editingTheme?.label ?? seedName ?? "",
    appearance:
      source && !getThemeColorsForMode(source, initialAppearance)
        ? source.appearance
        : initialAppearance,
    advanced,
    colors,
    guidedChanges: { light: false, dark: false },
    regenerateOnGuide: advanced,
  };
}

function guidedColors(appearance: ThemeAppearance, colors: ThemeColors): ThemeColors {
  const defaults = getStandardThemeColors(appearance);
  return createVividThemeColors(
    appearance,
    isThemeColor(colors.canvas.trim()) ? colors.canvas : defaults.canvas,
    isThemeColor(colors.accent.trim()) ? colors.accent : defaults.accent,
  );
}

export function changeDraftColor(
  draft: ThemeDraft,
  role: ThemeColorRole,
  value: string,
): ThemeDraft {
  const { appearance, advanced, colors } = draft;
  const current = colors[appearance];
  const guided = !advanced && SIMPLE_ROLES.includes(role) && isThemeColor(value.trim());
  let next: ThemeColors = { ...current, [role]: value };
  if (advanced) next = updateThemeColorFamily(appearance, current, role, value);
  else if (guided) next = guidedColors(appearance, next);

  return {
    ...draft,
    singleAppearance: draft.singleAppearance === appearance ? appearance : null,
    colors: { ...colors, [appearance]: next },
    guidedChanges: guided ? { ...draft.guidedChanges, [appearance]: true } : draft.guidedChanges,
    regenerateOnGuide: advanced || draft.regenerateOnGuide,
  };
}

export function changeDraftMode(
  draft: ThemeDraft,
  advanced: boolean,
  editingTheme: ThemeDefinition | null,
): ThemeDraft {
  // Looking at the advanced controls alone must never regenerate a managed palette.
  if (advanced || !draft.regenerateOnGuide) return { ...draft, advanced };
  const colors = { ...draft.colors };
  const guidedChanges = { ...draft.guidedChanges };
  const modes =
    editingTheme && getThemeModes(editingTheme).length > 1
      ? (["light", "dark"] as const)
      : [draft.appearance];
  for (const mode of modes) {
    colors[mode] = guidedColors(mode, colors[mode]);
    guidedChanges[mode] = true;
  }
  return { ...draft, advanced, colors, guidedChanges, regenerateOnGuide: false };
}

export function colorsForSave(draft: ThemeDraft): ThemeDraft["colors"] {
  if (draft.advanced) return draft.colors;
  const colors = { ...draft.colors };
  for (const mode of ["light", "dark"] as const) {
    if (draft.guidedChanges[mode]) colors[mode] = guidedColors(mode, colors[mode]);
  }
  return colors;
}
