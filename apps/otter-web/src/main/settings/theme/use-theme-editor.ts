/** Ported from T3 Code (github.com/pingdotgg/t3code at a107f8a07, apps/web/src/components/settings/ThemeEditorPanel.tsx; MIT, see THIRD_PARTY_NOTICES.md). */
import type { ThemeAppearance, ThemeColorRole, ThemeDefinition } from "@otter/shared/themes";
import { useCallback, useEffect, useState } from "react";
import { applyThemeColorPreview } from "../../theme/apply-theme";
import { singleAppearanceOf } from "../../theme/theme-palette";
import { saveTheme, themeMergeTarget, type ThemeSaved } from "./save-theme";
import { changeDraftColor, changeDraftMode, createThemeDraft } from "./theme-editor-draft";
import { colorFamily, SIMPLE_ROLES } from "./theme-editor-roles";

export type ThemeEditorProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: ThemeSaved;
  editingTheme: ThemeDefinition | null;
  initialAppearance: ThemeAppearance;
  seedTheme?: ThemeDefinition | null;
  seedName?: string | undefined;
  restoreTheme: () => void;
};

function saveErrorMessage(cause: unknown, isEditing: boolean) {
  if (cause instanceof Error) return cause.message;
  return isEditing ? "Could not save the theme." : "Could not create the theme.";
}

export function useThemeEditor({
  open,
  onOpenChange,
  onSaved,
  editingTheme,
  initialAppearance,
  seedTheme,
  seedName,
  restoreTheme,
}: ThemeEditorProps) {
  const [draft, setDraft] = useState(() =>
    createThemeDraft(initialAppearance, editingTheme, seedTheme, seedName),
  );
  const [seeded, setSeeded] = useState(open);
  const [error, setError] = useState<string | null>(null);
  const [roleQuery, setRoleQuery] = useState("");
  const [selectedRole, setSelectedRole] = useState<ThemeColorRole | null>(null);
  const { appearance } = draft;
  const colors = draft.colors[appearance];

  useEffect(() => {
    const openingOrClosing = open !== seeded;
    if (!openingOrClosing) return;
    // oxlint-disable-next-line react/set-state-in-effect -- Start or end the external editor session.
    setSeeded(open);
    if (!open) return;
    setDraft(createThemeDraft(initialAppearance, editingTheme, seedTheme, seedName));
    setSelectedRole(null);
    setError(null);
  }, [editingTheme, initialAppearance, open, seedName, seedTheme, seeded]);

  const mergeTarget = themeMergeTarget(draft.name, editingTheme);
  const taken = !editingTheme && mergeTarget ? singleAppearanceOf(mergeTarget) : null;
  useEffect(() => {
    if (!taken || taken !== appearance) return;
    // oxlint-disable-next-line react/set-state-in-effect -- A matching name selects the available palette.
    setDraft((current) =>
      current.appearance === taken
        ? { ...current, appearance: taken === "light" ? "dark" : "light" }
        : current,
    );
  }, [appearance, taken]);

  useEffect(() => {
    if (open && seeded) applyThemeColorPreview(colors, appearance);
  }, [appearance, colors, open, seeded]);

  useEffect(() => {
    if (open) return () => restoreTheme();
  }, [open, restoreTheme]);

  const changeColor = useCallback((role: ThemeColorRole, value: string) => {
    setDraft((current) => changeDraftColor(current, role, value));
  }, []);

  const selectRole = useCallback((role: ThemeColorRole) => {
    const visibleRole = colorFamily(role)?.role ?? role;
    setSelectedRole(visibleRole);
    if (!SIMPLE_ROLES.includes(visibleRole)) {
      setDraft((current) => (current.advanced ? current : { ...current, advanced: true }));
      setRoleQuery("");
    }
  }, []);

  const toggleRole = useCallback((role: ThemeColorRole) => {
    setSelectedRole((current) => (current === role ? null : role));
  }, []);

  return {
    draft,
    colors,
    mergeTarget,
    error,
    roleQuery,
    setRoleQuery,
    selectedRole,
    changeColor,
    selectRole,
    toggleRole,
    rename: (name: string) => {
      setDraft((current) => ({ ...current, name }));
      setError(null);
    },
    changeAppearance: (next: ThemeAppearance) =>
      setDraft((current) => ({ ...current, appearance: next })),
    changeMode: (advanced: boolean) => {
      if (!advanced && selectedRole && !SIMPLE_ROLES.includes(selectedRole)) setSelectedRole(null);
      setDraft((current) => changeDraftMode(current, advanced, editingTheme));
    },
    submit: () => {
      try {
        saveTheme(draft, editingTheme, mergeTarget, onSaved);
        onOpenChange(false);
      } catch (cause) {
        setError(saveErrorMessage(cause, editingTheme !== null));
      }
    },
  };
}

export type ThemeEditor = ReturnType<typeof useThemeEditor>;
