/** Ported from T3 Code (github.com/pingdotgg/t3code at a107f8a07, apps/web/src/components/settings/ThemeEditorPanel.tsx; MIT, see THIRD_PARTY_NOTICES.md). */
import type { ThemeAppearance, ThemeDefinition } from "@otter/shared/themes";
import {
  getCustomThemes,
  installCustomTheme,
  removeCustomTheme,
  updateCustomTheme,
} from "../../theme/custom-themes";
import { THEME_FILE_VERSION, parseThemeFile, themeIdFromName } from "../../theme/theme-files";
import { getThemeColorsForMode, getThemeModes } from "../../theme/theme-palette";
import { colorsForSave, type ThemeDraft } from "./theme-editor-draft";

export type ThemeSaved = (
  theme: ThemeDefinition,
  context: { created: boolean; mergedAppearance?: ThemeAppearance },
) => boolean;

export function themeMergeTarget(
  name: string,
  editingTheme: ThemeDefinition | null,
): ThemeDefinition | null {
  const label = name.trim().toLowerCase();
  if (!label) return null;
  const id = themeIdFromName(name);
  return (
    getCustomThemes().find(
      (theme) =>
        theme.id !== editingTheme?.id &&
        (theme.id === id || theme.label.trim().toLowerCase() === label),
    ) ?? null
  );
}

export function appearanceLockReason(
  appearance: ThemeAppearance,
  editingTheme: ThemeDefinition | null,
  mergeTarget: ThemeDefinition | null,
): string | null {
  if (editingTheme && !getThemeColorsForMode(editingTheme, appearance)) {
    return `“${editingTheme.label}” has no ${appearance} palette. Create a theme with the same name to add one.`;
  }
  if (!editingTheme && mergeTarget && getThemeColorsForMode(mergeTarget, appearance)) {
    return `“${mergeTarget.label}” already has a ${appearance} palette.`;
  }
  return null;
}

type SavedTheme = {
  theme: ThemeDefinition;
  context: Parameters<ThemeSaved>[1];
  undo: () => void;
};

function attemptRollback(rollback: () => void) {
  try {
    rollback();
  } catch {
    return;
  }
}

const otherAppearance = (appearance: ThemeAppearance) =>
  appearance === "light" ? "dark" : "light";

const keepCollection = (
  theme: ThemeDefinition,
  { collection }: ThemeDefinition,
): ThemeDefinition => ({ ...theme, ...(collection ? { collection } : {}) });

function mergeThemes(
  draft: ThemeDraft,
  editingTheme: ThemeDefinition | null,
  target: ThemeDefinition,
): SavedTheme {
  const modes = editingTheme ? getThemeModes(editingTheme) : [draft.appearance];
  const collision = modes.find((mode) => getThemeColorsForMode(target, mode));
  if (collision) {
    const taken = editingTheme ? `a ${collision} palette` : "light and dark palettes";
    throw new Error(`“${target.label}” already has ${taken}. Pick another name.`);
  }
  const colors = colorsForSave(draft);
  const merged = parseThemeFile({
    version: THEME_FILE_VERSION,
    id: target.id,
    name: target.label,
    appearance: target.appearance,
    colors: target.colors,
    variants: {
      ...target.variants,
      ...Object.fromEntries(modes.map((mode) => [mode, colors[mode]])),
    },
    ...(target.managed === true && !draft.advanced ? { managed: true } : {}),
  });
  const theme = updateCustomTheme(keepCollection(merged, target));
  if (editingTheme) {
    try {
      removeCustomTheme(editingTheme.id);
    } catch (cause) {
      attemptRollback(() => updateCustomTheme(target));
      throw cause;
    }
  }
  return {
    theme,
    context: { created: false, mergedAppearance: modes[0] },
    undo: () => {
      updateCustomTheme(target);
      if (editingTheme) installCustomTheme(editingTheme);
    },
  };
}

function updateTheme(draft: ThemeDraft, editingTheme: ThemeDefinition): SavedTheme {
  const { appearance } = editingTheme;
  const variant = otherAppearance(appearance);
  const colors = colorsForSave(draft);
  const updated = parseThemeFile({
    version: THEME_FILE_VERSION,
    id: editingTheme.id,
    name: draft.name,
    appearance,
    colors: colors[appearance],
    ...(getThemeColorsForMode(editingTheme, variant)
      ? { variants: { [variant]: colors[variant] } }
      : {}),
    ...(draft.advanced ? {} : { managed: true }),
  });
  return {
    theme: updateCustomTheme(keepCollection(updated, editingTheme)),
    context: { created: false },
    undo: () => {},
  };
}

function createTheme(draft: ThemeDraft): SavedTheme {
  const appearance = draft.singleAppearance ?? draft.appearance;
  const variant = otherAppearance(appearance);
  const colors = colorsForSave(draft);
  const theme = installCustomTheme(
    parseThemeFile({
      version: THEME_FILE_VERSION,
      name: draft.name,
      appearance,
      colors: colors[appearance],
      ...(draft.singleAppearance ? {} : { variants: { [variant]: colors[variant] } }),
      ...(draft.advanced ? {} : { managed: true }),
    }),
  );
  return { theme, context: { created: true }, undo: () => removeCustomTheme(theme.id) };
}

export function saveTheme(
  draft: ThemeDraft,
  editingTheme: ThemeDefinition | null,
  mergeTarget: ThemeDefinition | null,
  onSaved: ThemeSaved,
) {
  if (!draft.name.trim()) throw new Error("Name your theme first.");
  const updateOrCreate = () =>
    editingTheme ? updateTheme(draft, editingTheme) : createTheme(draft);
  const { theme, context, undo } = mergeTarget
    ? mergeThemes(draft, editingTheme, mergeTarget)
    : updateOrCreate();
  if (onSaved(theme, context)) return;
  attemptRollback(undo);
  throw new Error("Theme saved, but it could not be made active. Try again.");
}
