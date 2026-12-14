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
  // A rename keeps the original id. Either the id or the visible label can match.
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

function restoreMerge(target: ThemeDefinition, retired?: ThemeDefinition | null) {
  try {
    updateCustomTheme(target);
    if (retired) installCustomTheme(retired);
  } catch {
    // Surface the original failure even if storage is also unavailable during rollback.
  }
}

export function saveTheme(
  draft: ThemeDraft,
  editingTheme: ThemeDefinition | null,
  mergeTarget: ThemeDefinition | null,
  onSaved: ThemeSaved,
) {
  const { name, appearance, advanced } = draft;
  if (!name.trim()) throw new Error("Name your theme first.");
  const colors = colorsForSave(draft);
  let saved: ThemeDefinition;
  let mergedAppearance: ThemeAppearance | undefined;

  if (mergeTarget) {
    const modes = editingTheme ? getThemeModes(editingTheme) : [appearance];
    const collision = modes.find((mode) => getThemeColorsForMode(mergeTarget, mode));
    if (collision) {
      const taken = editingTheme ? `a ${collision} palette` : "light and dark palettes";
      throw new Error(`“${mergeTarget.label}” already has ${taken}. Pick another name.`);
    }
    mergedAppearance = modes[0];
    saved = updateCustomTheme({
      ...parseThemeFile({
        version: THEME_FILE_VERSION,
        id: mergeTarget.id,
        name: mergeTarget.label,
        appearance: mergeTarget.appearance,
        colors: mergeTarget.colors,
        variants: {
          ...mergeTarget.variants,
          ...Object.fromEntries(modes.map((mode) => [mode, colors[mode]])),
        },
        ...(mergeTarget.managed === true && !advanced ? { managed: true } : {}),
      }),
      ...(mergeTarget.collection ? { collection: mergeTarget.collection } : {}),
    });
    if (editingTheme) {
      try {
        removeCustomTheme(editingTheme.id);
      } catch (cause) {
        // Undo the new palette so a retry won't collide with this partial merge.
        restoreMerge(mergeTarget);
        throw cause;
      }
    }
  } else if (editingTheme) {
    const base = editingTheme.appearance;
    const variant = base === "light" ? "dark" : "light";
    saved = updateCustomTheme({
      ...parseThemeFile({
        version: THEME_FILE_VERSION,
        id: editingTheme.id,
        name,
        appearance: base,
        colors: colors[base],
        ...(getThemeColorsForMode(editingTheme, variant)
          ? { variants: { [variant]: colors[variant] } }
          : {}),
        ...(advanced ? {} : { managed: true }),
      }),
      ...(editingTheme.collection ? { collection: editingTheme.collection } : {}),
    });
  } else {
    const base = draft.singleAppearance ?? appearance;
    const variant = base === "light" ? "dark" : "light";
    saved = installCustomTheme(
      parseThemeFile({
        version: THEME_FILE_VERSION,
        name,
        appearance: base,
        colors: colors[base],
        ...(draft.singleAppearance ? {} : { variants: { [variant]: colors[variant] } }),
        ...(advanced ? {} : { managed: true }),
      }),
    );
  }

  const created = !editingTheme && !mergedAppearance;
  if (onSaved(saved, { created, ...(mergedAppearance ? { mergedAppearance } : {}) })) return;
  if (created) {
    try {
      removeCustomTheme(saved.id);
    } catch {
      // A retry is only possible if storage still accepts writes.
    }
  } else if (mergeTarget && mergedAppearance) {
    restoreMerge(mergeTarget, editingTheme);
  }
  throw new Error("Theme saved, but it could not be made active. Try again.");
}
