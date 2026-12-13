/** Ported from T3 Code (github.com/pingdotgg/t3code at a107f8a07, apps/web/src/components/settings/ThemeEditorPanel.tsx; MIT, see THIRD_PARTY_NOTICES.md). */
import type { ThemeAppearance, ThemeColorRole, ThemeDefinition } from "@otter/shared/themes";
import { Button } from "@otter/ui/components/button";
import { Input } from "@otter/ui/components/input";
import { Switch } from "@otter/ui/components/switch";
import { Toggle, ToggleGroup } from "@otter/ui/components/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@otter/ui/components/tooltip";
import { PaintbrushIcon, PlusIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { applyThemeColorPreview } from "../../theme/apply-theme";
import { singleAppearanceOf } from "../../theme/theme-palette";
import { appearanceLockReason, saveTheme, themeMergeTarget, type ThemeSaved } from "./save-theme";
import { getThemeRoleLabel, ThemeColorField } from "./theme-color-picker";
import { changeDraftColor, changeDraftMode, createThemeDraft } from "./theme-editor-draft";
import { ThemeEditorFrame } from "./theme-editor-frame";
import { colorFamily, ROLE_GROUPS, SIMPLE_ROLES } from "./theme-editor-roles";
import { useThemeRoleUsage } from "./use-theme-role-usage";

export function ThemeEditorPanel({
  open,
  onOpenChange,
  onSaved,
  editingTheme,
  initialAppearance,
  seedTheme,
  seedName,
  restoreTheme,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: ThemeSaved;
  editingTheme: ThemeDefinition | null;
  initialAppearance: ThemeAppearance;
  seedTheme?: ThemeDefinition | null;
  seedName?: string | undefined;
  restoreTheme: () => void;
}) {
  const isEditing = editingTheme !== null;
  const [draft, setDraft] = useState(() =>
    createThemeDraft(initialAppearance, editingTheme, seedTheme, seedName),
  );
  const [seeded, setSeeded] = useState(open);
  const [error, setError] = useState<string | null>(null);
  const [roleQuery, setRoleQuery] = useState("");
  const [selectedRole, setSelectedRole] = useState<ThemeColorRole | null>(null);
  const { name, appearance, advanced } = draft;
  const colors = draft.colors[appearance];

  // Seed once per opening. External changes may remove the edited theme while it is open.
  useEffect(() => {
    if (open === seeded) return;
    // oxlint-disable-next-line react/set-state-in-effect -- Start or end the external editor session.
    setSeeded(open);
    if (!open) return;
    setDraft(createThemeDraft(initialAppearance, editingTheme, seedTheme, seedName));
    setSelectedRole(null);
    setError(null);
  }, [editingTheme, initialAppearance, open, seedName, seedTheme, seeded]);

  const mergeTarget = themeMergeTarget(name, editingTheme);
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

  const usageCount = useThemeRoleUsage(open ? selectedRole : null, advanced, colors);
  const selectedLabel = selectedRole
    ? (advanced && colorFamily(selectedRole)?.label) || getThemeRoleLabel(selectedRole)
    : null;

  const updateColor = useCallback((role: ThemeColorRole, value: string) => {
    setDraft((current) => changeDraftColor(current, role, value));
  }, []);

  const selectThemeRole = useCallback((role: ThemeColorRole) => {
    const visibleRole = colorFamily(role)?.role ?? role;
    setSelectedRole(visibleRole);
    if (!SIMPLE_ROLES.includes(visibleRole)) {
      setDraft((current) => (current.advanced ? current : { ...current, advanced: true }));
      setRoleQuery("");
    }
  }, []);

  const toggleThemeRole = useCallback((role: ThemeColorRole) => {
    setSelectedRole((current) => (current === role ? null : role));
  }, []);

  const handleAdvancedChange = (checked: boolean) => {
    if (!checked && selectedRole && !SIMPLE_ROLES.includes(selectedRole)) setSelectedRole(null);
    setDraft((current) => changeDraftMode(current, checked, editingTheme));
  };

  const handleSubmit = () => {
    try {
      saveTheme(draft, editingTheme, mergeTarget, onSaved);
      onOpenChange(false);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : isEditing
            ? "Could not save the theme."
            : "Could not create the theme.",
      );
    }
  };

  const renderAppearanceButton = (appearance: ThemeAppearance) => {
    const lockReason = appearanceLockReason(appearance, editingTheme, mergeTarget);
    // A locked mode stays hoverable so the tooltip can say why it is off;
    // a real disabled attribute would swallow the pointer events.
    const button = (
      <Toggle aria-disabled={lockReason !== null} value={appearance}>
        {appearance === "light" ? "Light" : "Dark"}
      </Toggle>
    );
    if (lockReason === null) return button;
    return (
      <Tooltip>
        <TooltipTrigger render={button} />
        <TooltipPopup>{lockReason}</TooltipPopup>
      </Tooltip>
    );
  };

  const renderColorField = (role: ThemeColorRole, label: string) => (
    <ThemeColorField
      key={role}
      label={label}
      onChange={updateColor}
      onSelect={selectThemeRole}
      onToggleSelected={toggleThemeRole}
      role={role}
      selected={selectedRole === role}
      value={colors[role]}
    />
  );

  const query = roleQuery.trim().toLowerCase();
  const groups =
    advanced && query
      ? ROLE_GROUPS.map((group) => ({
          ...group,
          families: group.families.filter((family) =>
            [family.label, ...family.roles.map(getThemeRoleLabel)]
              .join(" ")
              .toLowerCase()
              .includes(query),
          ),
        })).filter((group) => group.families.length > 0)
      : ROLE_GROUPS;

  if (!open) return null;
  return (
    <ThemeEditorFrame
      title={isEditing ? "Edit theme" : "Create theme"}
      subtitle={
        selectedLabel
          ? `${selectedLabel} · ${usageCount ?? 0} ${usageCount === 1 ? "use" : "uses"}`
          : "Select a color below"
      }
      onClose={() => onOpenChange(false)}
    >
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto py-3 pl-3 pr-1.5">
        <label className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] items-center gap-3">
          <span className="text-sm font-medium">Theme name</span>
          <Input
            autoFocus
            size="sm"
            onChange={(event) => {
              const name = event.currentTarget.value;
              setDraft((current) => ({ ...current, name }));
              setError(null);
            }}
            placeholder={isEditing ? "Theme name" : "e.g. Aurora"}
            value={name}
          />
        </label>
        {error ? (
          <p aria-live="polite" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] items-center gap-3">
          <span className="text-sm font-medium">Appearance</span>
          <ToggleGroup
            aria-label="Theme appearance"
            variant="segmented"
            value={[appearance]}
            onValueChange={(next) => {
              const appearance = next[0];
              if (
                (appearance === "light" || appearance === "dark") &&
                appearanceLockReason(appearance, editingTheme, mergeTarget) === null
              ) {
                setDraft((current) => ({ ...current, appearance }));
              }
            }}
          >
            {renderAppearanceButton("light")}
            {renderAppearanceButton("dark")}
          </ToggleGroup>
        </div>
        <div className="space-y-3">
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] items-start gap-3">
            <div>
              <h3 className="text-sm font-medium">Colors</h3>
              {advanced ? null : (
                <p className="text-xs text-muted-foreground">Two colors, rest derived</p>
              )}
            </div>
            <div className="flex min-w-0 items-start gap-3">
              {advanced ? (
                <Input
                  aria-label="Filter colors"
                  className="min-w-0 flex-1"
                  onChange={(event) => setRoleQuery(event.currentTarget.value)}
                  placeholder="Filter colors"
                  size="sm"
                  value={roleQuery}
                />
              ) : null}
              <label className="ml-auto flex shrink-0 cursor-pointer items-center gap-2 pt-0.5 text-sm font-medium">
                <span>Advanced</span>
                <Switch
                  aria-label="Use advanced theme colors"
                  checked={advanced}
                  onCheckedChange={handleAdvancedChange}
                />
              </label>
            </div>
          </div>
          {advanced ? (
            <div className="space-y-5">
              {groups.map((group) => (
                <section className="space-y-2" key={group.id}>
                  <h4 className="text-sm font-medium text-foreground">{group.title}</h4>
                  <div className="grid gap-1">
                    {group.families.map((family) => renderColorField(family.role, family.label))}
                  </div>
                </section>
              ))}
              {groups.length === 0 ? (
                <p className="text-xs text-muted-foreground">No matches.</p>
              ) : null}
            </div>
          ) : (
            <div className="grid gap-1">
              {SIMPLE_ROLES.map((role) =>
                renderColorField(role, role === "canvas" ? "Background" : "Accent"),
              )}
            </div>
          )}
        </div>
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-border/70 px-3 py-2">
        <Button size="sm" variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button disabled={!name.trim()} size="sm" onClick={handleSubmit}>
          {isEditing ? (
            mergeTarget ? (
              `Merge into “${mergeTarget.label}”`
            ) : (
              "Save changes"
            )
          ) : mergeTarget ? (
            <>
              <PlusIcon />
              {`Add ${appearance} palette`}
            </>
          ) : (
            <>
              <PaintbrushIcon />
              Create theme
            </>
          )}
        </Button>
      </div>
    </ThemeEditorFrame>
  );
}
