/** Ported from T3 Code (github.com/pingdotgg/t3code at a107f8a07, apps/web/src/components/settings/ThemeImportDialog.tsx; MIT, see THIRD_PARTY_NOTICES.md). */
import {
  getCustomThemes,
  installCustomTheme,
  removeCustomTheme,
  updateCustomTheme,
} from "../../theme/custom-themes";
import type { ThemeDefinition } from "@otter/shared/themes";
import { parseThemeFile, THEME_FILE_VERSION } from "../../theme/theme-files";
import {
  humanizeThemeName,
  isVsCodeThemeFile,
  pairVsCodeThemes,
  parseVsCodeThemeFile,
  resolveThemeLabelCollisions,
} from "../../theme/vscode-theme-import";

export type ImportableThemeFile = Pick<File, "name" | "size" | "text">;

// Check size before reading files into memory or highlighting their contents.
export const MAX_THEME_FILE_BYTES = 256 * 1024;

function formatByteSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} bytes`;
}

export function describeOversizedThemeFile(bytes: number): string | null {
  if (bytes <= MAX_THEME_FILE_BYTES) return null;
  return `That file is ${formatByteSize(bytes)}. Theme files are only a few KB, so this one was not read (limit ${formatByteSize(MAX_THEME_FILE_BYTES)}).`;
}

function versionedCopy(theme: ThemeDefinition, preferredName: string | null): ThemeDefinition {
  const taken = new Set(getCustomThemes().map((existing) => existing.id));
  const copyNamed = (name: string) =>
    parseThemeFile({
      version: THEME_FILE_VERSION,
      name,
      appearance: theme.appearance,
      colors: theme.colors,
      variants: theme.variants,
      managed: theme.managed,
    });

  if (preferredName && preferredName.toLowerCase() !== theme.label.toLowerCase()) {
    const candidate = copyNamed(preferredName.slice(0, 48));
    if (!taken.has(candidate.id)) return candidate;
  }
  for (let copy = 1; copy < 100; copy += 1) {
    const suffix = ` (${copy})`;
    const candidate = copyNamed(theme.label.slice(0, 48 - suffix.length) + suffix);
    if (!taken.has(candidate.id)) return candidate;
  }
  throw new Error(`Too many copies of "${theme.label}".`);
}

export function parseThemeJson(json: string): ThemeDefinition {
  const value: unknown = JSON.parse(json);
  return isVsCodeThemeFile(value) ? parseVsCodeThemeFile(value) : parseThemeFile(value);
}

export async function readThemeBatch(files: readonly ImportableThemeFile[]) {
  const failures: string[] = [];
  const parsed: Array<{ theme: ThemeDefinition; sourceName: string }> = [];
  for (const file of files) {
    if (file.size > MAX_THEME_FILE_BYTES) {
      failures.push(`${file.name}: too large`);
      continue;
    }
    try {
      parsed.push({ sourceName: file.name, theme: parseThemeJson(await file.text()) });
    } catch (cause) {
      failures.push(`${file.name}: ${cause instanceof Error ? cause.message : "not a theme file"}`);
    }
  }
  return { themes: pairVsCodeThemes(resolveThemeLabelCollisions(parsed)), failures };
}

export function installThemeBatch(themes: readonly ThemeDefinition[]) {
  const installed: ThemeDefinition[] = [];
  const conflicts: ThemeDefinition[] = [];
  const failures: string[] = [];
  for (const theme of themes) {
    if (getCustomThemes().some((existing) => existing.id === theme.id)) {
      conflicts.push(theme);
      continue;
    }
    try {
      installed.push(installCustomTheme(theme));
    } catch (cause) {
      failures.push(
        `${theme.label}: ${cause instanceof Error ? cause.message : "could not install"}`,
      );
    }
  }
  return { installed, conflicts, failures };
}

export function resolveThemeConflicts(
  conflicts: readonly ThemeDefinition[],
  mode: "update" | "copy",
  fileName: string | null,
) {
  const resolved: ThemeDefinition[] = [];
  const failures: string[] = [];
  const preferredName =
    conflicts.length === 1 && fileName ? humanizeThemeName(fileName.replace(/\.[^.]+$/, "")) : null;
  for (const theme of conflicts) {
    try {
      if (mode === "copy") {
        resolved.push(installCustomTheme(versionedCopy(theme, preferredName)));
      } else {
        const collection = getCustomThemes().find(
          (existing) => existing.id === theme.id,
        )?.collection;
        resolved.push(updateCustomTheme(collection ? { ...theme, collection } : theme));
      }
    } catch (cause) {
      failures.push(`${theme.label}: ${cause instanceof Error ? cause.message : "failed"}`);
    }
  }
  return { resolved, failures };
}

export function installAndActivateTheme(
  theme: ThemeDefinition,
  activate: (theme: ThemeDefinition) => boolean,
) {
  const installed = installCustomTheme(theme);
  if (activate(installed)) return;
  // Leave the id available for another attempt if the selection couldn't be persisted.
  try {
    removeCustomTheme(installed.id);
  } catch {
    // Report the original activation error if storage is unavailable.
  }
  throw new Error("Theme added, but it could not be selected. Try again.");
}
