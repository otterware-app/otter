/** Ported from T3 Code (github.com/pingdotgg/t3code at a107f8a07, apps/web/src/components/settings/ThemeEditorPanel.tsx; MIT, see THIRD_PARTY_NOTICES.md). */
import type { ThemeAppearance, ThemeColorRole, ThemeDefinition } from "@otter/shared/themes";
import { Button } from "@otter/ui/components/button";
import { Input } from "@otter/ui/components/input";
import { Switch } from "@otter/ui/components/switch";
import { Toggle, ToggleGroup } from "@otter/ui/components/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "@otter/ui/components/tooltip";
import { PaintbrushIcon, PlusIcon } from "lucide-react";
import { appearanceLockReason } from "./save-theme";
import { getThemeRoleLabel, ThemeColorField } from "./theme-color-picker";
import { ThemeEditorFrame } from "./theme-editor-frame";
import { colorFamily, ROLE_GROUPS, SIMPLE_ROLES } from "./theme-editor-roles";
import { useThemeEditor, type ThemeEditor, type ThemeEditorProps } from "./use-theme-editor";
import { useThemeRoleUsage } from "./use-theme-role-usage";

export function ThemeEditorPanel(props: ThemeEditorProps) {
  const { open, onOpenChange, editingTheme } = props;
  const isEditing = editingTheme !== null;
  const editor = useThemeEditor(props);
  const { draft, mergeTarget, error } = editor;
  const { appearance } = draft;
  const usage = useSelectedColorUsage(open, editor);

  if (!open) return null;
  return (
    <ThemeEditorFrame
      title={isEditing ? "Edit theme" : "Create theme"}
      subtitle={usage ?? "Select a color below"}
      onClose={() => onOpenChange(false)}
    >
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto py-3 pl-3 pr-1.5">
        <label className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] items-center gap-3">
          <span className="text-sm font-medium">Theme name</span>
          <Input
            autoFocus
            size="sm"
            onChange={(event) => editor.rename(event.currentTarget.value)}
            placeholder={isEditing ? "Theme name" : "e.g. Aurora"}
            value={draft.name}
          />
        </label>
        {error ? (
          <p aria-live="polite" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <AppearanceField
          appearance={appearance}
          lockReasonOf={(mode) => appearanceLockReason(mode, editingTheme, mergeTarget)}
          onChange={editor.changeAppearance}
        />
        <ColorsField editor={editor} />
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-border/70 px-3 py-2">
        <Button size="sm" variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button disabled={!draft.name.trim()} size="sm" onClick={editor.submit}>
          <SaveLabel isEditing={isEditing} mergeTarget={mergeTarget} appearance={appearance} />
        </Button>
      </div>
    </ThemeEditorFrame>
  );
}

function useSelectedColorUsage(open: boolean, { draft, colors, selectedRole }: ThemeEditor) {
  const uses = useThemeRoleUsage(open ? selectedRole : null, draft.advanced, colors) ?? 0;
  if (!selectedRole) return null;
  const label =
    (draft.advanced && colorFamily(selectedRole)?.label) || getThemeRoleLabel(selectedRole);
  return `${label} · ${uses} ${uses === 1 ? "use" : "uses"}`;
}

const APPEARANCES = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
] as const;

function AppearanceField({
  appearance,
  lockReasonOf,
  onChange,
}: {
  appearance: ThemeAppearance;
  lockReasonOf: (appearance: ThemeAppearance) => string | null;
  onChange: (appearance: ThemeAppearance) => void;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] items-center gap-3">
      <span className="text-sm font-medium">Appearance</span>
      <ToggleGroup
        aria-label="Theme appearance"
        variant="segmented"
        value={[appearance]}
        onValueChange={([chosen]) => {
          const next = APPEARANCES.find(({ value }) => value === chosen)?.value;
          if (next && lockReasonOf(next) === null) onChange(next);
        }}
      >
        {APPEARANCES.map(({ value, label }) => (
          <AppearanceToggle
            key={value}
            value={value}
            label={label}
            lockReason={lockReasonOf(value)}
          />
        ))}
      </ToggleGroup>
    </div>
  );
}

function AppearanceToggle({
  value,
  label,
  lockReason,
}: {
  value: ThemeAppearance;
  label: string;
  lockReason: string | null;
}) {
  const hoverableToggle = (
    <Toggle aria-disabled={lockReason !== null} value={value}>
      {label}
    </Toggle>
  );
  if (lockReason === null) return hoverableToggle;
  return (
    <Tooltip>
      <TooltipTrigger render={hoverableToggle} />
      <TooltipPopup>{lockReason}</TooltipPopup>
    </Tooltip>
  );
}

function ColorsField({ editor }: { editor: ThemeEditor }) {
  const { roleQuery, setRoleQuery, changeMode } = editor;
  const { advanced } = editor.draft;
  return (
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
              onCheckedChange={changeMode}
            />
          </label>
        </div>
      </div>
      {advanced ? (
        <AdvancedColors editor={editor} />
      ) : (
        <ColorList
          editor={editor}
          fields={SIMPLE_ROLES.map((role) => ({
            role,
            label: role === "canvas" ? "Background" : "Accent",
          }))}
        />
      )}
    </div>
  );
}

function groupsMatching(typed: string) {
  const query = typed.trim().toLowerCase();
  if (!query) return ROLE_GROUPS;
  return ROLE_GROUPS.map((group) => ({
    ...group,
    families: group.families.filter((family) =>
      [family.label, ...family.roles.map(getThemeRoleLabel)]
        .join(" ")
        .toLowerCase()
        .includes(query),
    ),
  })).filter((group) => group.families.length > 0);
}

function AdvancedColors({ editor }: { editor: ThemeEditor }) {
  const groups = groupsMatching(editor.roleQuery);
  return (
    <div className="space-y-5">
      {groups.map((group) => (
        <section className="space-y-2" key={group.id}>
          <h4 className="text-sm font-medium text-foreground">{group.title}</h4>
          <ColorList editor={editor} fields={group.families} />
        </section>
      ))}
      {groups.length === 0 ? <p className="text-xs text-muted-foreground">No matches.</p> : null}
    </div>
  );
}

function ColorList({
  editor: { colors, selectedRole, changeColor, selectRole, toggleRole },
  fields,
}: {
  editor: ThemeEditor;
  fields: ReadonlyArray<{ role: ThemeColorRole; label: string }>;
}) {
  return (
    <div className="grid gap-1">
      {fields.map(({ role, label }) => (
        <ThemeColorField
          key={role}
          label={label}
          onChange={changeColor}
          onSelect={selectRole}
          onToggleSelected={toggleRole}
          role={role}
          selected={selectedRole === role}
          value={colors[role]}
        />
      ))}
    </div>
  );
}

function SaveLabel({
  isEditing,
  mergeTarget,
  appearance,
}: {
  isEditing: boolean;
  mergeTarget: ThemeDefinition | null;
  appearance: ThemeAppearance;
}) {
  if (isEditing) return mergeTarget ? `Merge into “${mergeTarget.label}”` : "Save changes";
  return mergeTarget ? (
    <>
      <PlusIcon />
      {`Add ${appearance} palette`}
    </>
  ) : (
    <>
      <PaintbrushIcon />
      Create theme
    </>
  );
}
