/** Ported from T3 Code (github.com/pingdotgg/t3code at a107f8a07, apps/web/src/components/settings/ThemeEditorHost.tsx; MIT, see THIRD_PARTY_NOTICES.md). */
import { toast } from "@otter/ui/components/toast";
import { lazy, Suspense, useSyncExternalStore } from "react";
import { getThemeChoice, refreshTheme, setThemeForAppearance } from "../../theme/apply-theme";
import {
  getCustomThemes,
  getThemeDefinition,
  subscribeToCustomThemes,
} from "../../theme/custom-themes";
import { getThemeModes } from "../../theme/theme-palette";
import type { ThemeSaved } from "./save-theme";
import { useThemeEditorStore, type ThemeEditorSession } from "./theme-editor-store";

const ThemeEditorPanel = lazy(() =>
  import("./theme-editor-panel").then((module) => ({ default: module.ThemeEditorPanel })),
);

// A theme removed while its editor is open is saved as a new theme.
const handleSaved: ThemeSaved = (savedTheme, { created, mergedAppearance }) => {
  if (!created && !mergedAppearance) {
    // Refresh the edited palette without replacing the other appearance's selection.
    const choice = getThemeChoice();
    const wasActive = choice.light === savedTheme.id || choice.dark === savedTheme.id;
    if (wasActive) refreshTheme();
    toast.success(`${savedTheme.label} saved`, {
      description: wasActive ? "Your changes are now active." : "Your changes are saved.",
    });
    return true;
  }

  const definition = getThemeDefinition(savedTheme.id);
  if (!definition) {
    toast.error("Could not save your theme", {
      description: "Browser storage is unavailable, so the change was not kept.",
    });
    return false;
  }
  for (const mode of getThemeModes(definition)) setThemeForAppearance(mode, savedTheme.id);
  if (mergedAppearance) {
    toast.success(`${savedTheme.label} updated`, {
      description: `Its ${mergedAppearance} palette was added.`,
    });
  } else {
    toast.success(`${savedTheme.label} created`, { description: "It’s now active." });
  }
  return true;
};

// The live preview must survive navigation away from Settings.
export function ThemeEditorHost() {
  const session = useThemeEditorStore((store) => store.session);
  if (!session) return null;
  return (
    <Suspense fallback={null}>
      <OpenThemeEditor key={session.id} session={session} />
    </Suspense>
  );
}

function OpenThemeEditor({ session }: { session: ThemeEditorSession }) {
  const closeThemeEditor = useThemeEditorStore((store) => store.closeThemeEditor);
  const themes = useSyncExternalStore(subscribeToCustomThemes, getCustomThemes);
  return (
    <ThemeEditorPanel
      editingTheme={getThemeDefinition(session.editingThemeId, themes)}
      initialAppearance={session.initialAppearance}
      onOpenChange={(open) => {
        if (!open) closeThemeEditor();
      }}
      onSaved={handleSaved}
      open
      restoreTheme={refreshTheme}
      seedName={session.seedName ?? undefined}
      seedTheme={getThemeDefinition(session.seedThemeId, themes)}
    />
  );
}
