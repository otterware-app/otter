import { APP_THEMES, type ThemeDefinition } from "@otter/shared/themes";
import { Button } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { SettingsResetButton, SettingsSection } from "@otter/ui/components/settings";
import { toast } from "@otter/ui/components/toast";
import { HintTooltip, TooltipProvider } from "@otter/ui/components/tooltip";
import {
  CopyIcon,
  EllipsisIcon,
  PaintbrushIcon,
  PenLineIcon,
  PlusIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  appearance,
  INITIAL_THEME_ID,
  setThemeForAppearance,
  useAppThemes,
  useThemeChoice,
} from "../../theme/apply-theme";
import { getThemeModes } from "../../theme/theme-palette";
import { removeCustomTheme } from "../../theme/custom-themes";
import { serializeThemeFile } from "../../theme/theme-files";
import { searchableSetting } from "../settings-catalog";
import { ThemeCard } from "./theme-cards";
import { ThemeImportDialog } from "./theme-import-dialog";
import { useThemeEditorStore } from "./theme-editor-store";

function ThemeGrid({ children }: { children: ReactNode }) {
  return (
    <div className="@container">
      <div className="grid grid-cols-2 gap-2 @min-[28rem]:grid-cols-3 @min-[40rem]:grid-cols-4">
        {children}
      </div>
    </div>
  );
}

function ThemeGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <h4 className="px-[17px] text-xs text-muted-foreground">{title}</h4>
      <ThemeGrid>{children}</ThemeGrid>
    </div>
  );
}

function downloadThemeFile(filename: string, contents: string): void {
  const url = URL.createObjectURL(new Blob([contents], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function ThemeLibrary() {
  const choice = useThemeChoice();
  const themes = useAppThemes();
  const openThemeEditor = useThemeEditorStore((store) => store.openThemeEditor);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [removing, setRemoving] = useState<ThemeDefinition | null>(null);

  const wear = (theme: ThemeDefinition) => {
    for (const mode of getThemeModes(theme)) setThemeForAppearance(mode, theme.id);
  };

  const duplicate = (theme: ThemeDefinition) =>
    openThemeEditor({
      editingThemeId: null,
      seedThemeId: theme.id,
      seedName: `${theme.label} copy`,
      initialAppearance: appearance(),
    });

  const card = (theme: ThemeDefinition, custom: boolean) => (
    <ThemeCard
      key={theme.id}
      theme={theme}
      pickedModes={(["light", "dark"] as const).filter((m) => choice[m] === theme.id)}
      onPick={(modes) => {
        for (const mode of modes) setThemeForAppearance(mode, theme.id);
      }}
      actions={
        custom ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button aria-label={`More for ${theme.label}`} size="icon-xs" variant="ghost" />
              }
            >
              <EllipsisIcon />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem
                icon={<PenLineIcon />}
                onClick={() =>
                  openThemeEditor({
                    editingThemeId: theme.id,
                    seedThemeId: null,
                    seedName: null,
                    initialAppearance: appearance(),
                  })
                }
              >
                Edit
              </DropdownMenuItem>
              <DropdownMenuItem icon={<CopyIcon />} onClick={() => duplicate(theme)}>
                Duplicate
              </DropdownMenuItem>
              <DropdownMenuItem
                icon={<UploadIcon />}
                onClick={() => downloadThemeFile(`${theme.id}.json`, serializeThemeFile(theme))}
              >
                Export theme file
              </DropdownMenuItem>
              <DropdownMenuItem
                icon={<Trash2Icon />}
                variant="destructive"
                onClick={() => setRemoving(theme)}
              >
                Remove
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <HintTooltip label="Duplicate theme">
            <Button
              aria-label={`Duplicate ${theme.label}`}
              size="icon-xs"
              variant="ghost"
              onClick={() => duplicate(theme)}
            >
              <CopyIcon />
            </Button>
          </HintTooltip>
        )
      }
    />
  );
  const builtIn = themes.filter((theme) => APP_THEMES.includes(theme));
  const custom = themes.filter((theme) => !APP_THEMES.includes(theme));

  return (
    <SettingsSection
      {...searchableSetting("themes")}
      variant="plain"
      headerAction={
        <div className="flex items-center gap-2">
          {choice.light !== INITIAL_THEME_ID || choice.dark !== INITIAL_THEME_ID ? (
            <SettingsResetButton
              label="themes"
              onClick={() => {
                setThemeForAppearance("light", INITIAL_THEME_ID);
                setThemeForAppearance("dark", INITIAL_THEME_ID);
              }}
            />
          ) : null}
          <Button
            size="xs"
            variant="outline"
            onClick={() =>
              openThemeEditor({
                editingThemeId: null,
                seedThemeId: choice[appearance()],
                seedName: null,
                initialAppearance: appearance(),
              })
            }
          >
            <PaintbrushIcon />
            Create theme
          </Button>
          <Button size="xs" variant="outline" onClick={() => setIsImportOpen(true)}>
            <PlusIcon />
            Add theme
          </Button>
        </div>
      }
    >
      <TooltipProvider>
        {/* Headings only once there are themes of your own to tell apart. */}
        {custom.length > 0 ? (
          <div className="space-y-4">
            <ThemeGroup title="Built-in">{builtIn.map((theme) => card(theme, false))}</ThemeGroup>
            <ThemeGroup title="Yours">{custom.map((theme) => card(theme, true))}</ThemeGroup>
          </div>
        ) : (
          <ThemeGrid>{builtIn.map((theme) => card(theme, false))}</ThemeGrid>
        )}
      </TooltipProvider>
      <ThemeImportDialog
        open={isImportOpen}
        onOpenChange={setIsImportOpen}
        onImported={(imported) => {
          wear(imported);
          const modes = getThemeModes(imported);
          toast.success(`${imported.label} added`, {
            description:
              modes.length === 1 ? `It’s now your ${modes[0]} theme.` : "It’s now active.",
          });
          return true;
        }}
        onImportedMany={(imported, { updated }) => {
          const verb = updated ? "updated" : "added";
          toast.success(
            imported.length === 1
              ? `${imported[0]!.label} ${verb}`
              : `${imported.length} themes ${verb}`,
            { description: imported.map((theme) => theme.label).join(", ") },
          );
        }}
      />
      <Dialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={`Remove “${removing?.label}”?`}
        description="It’s removed on all your devices. You can bring it back anytime by importing its JSON file."
        confirmLabel="Remove theme"
        confirmVariant="destructive"
        onConfirm={() => {
          if (!removing) return;
          for (const mode of ["light", "dark"] as const) {
            if (choice[mode] === removing.id) setThemeForAppearance(mode, INITIAL_THEME_ID);
          }
          try {
            removeCustomTheme(removing.id);
          } catch {
            toast.error("Couldn’t remove theme", { description: "Try again." });
          }
        }}
      />
    </SettingsSection>
  );
}
