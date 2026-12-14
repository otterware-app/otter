import {
  getThemeColorsForAppearance,
  type ThemeColors,
  type ThemeDefinition,
} from "@otter/shared/themes";
import { CheckIcon } from "lucide-react";
import { cn } from "@otter/ui/lib/utils";
import type { CSSProperties, ReactNode } from "react";
import type { ColorScheme } from "../appearance-controls";

function MiniWindow({ colors }: { colors: ThemeColors }) {
  const line = (width: string, extra?: CSSProperties) => (
    <span
      className="block h-1.5 rounded-full"
      style={{ width, backgroundColor: colors.textMuted, opacity: 0.6, ...extra }}
    />
  );
  return (
    <span className="flex size-full" style={{ backgroundColor: colors.canvas }}>
      <span
        className="flex w-[26%] flex-col gap-1.5 px-2 pt-2.5"
        style={{
          backgroundColor: colors.sidebar,
          borderRight: `1px solid ${colors.sidebarBorder}`,
        }}
      >
        <span
          className="block h-2 rounded-full"
          style={{
            backgroundColor: colors.sidebarRowSelected,
            border: `1px solid ${colors.input}`,
          }}
        />
        {line("80%")}
        {line("65%")}
        {line("72%")}
      </span>
      <span className="relative flex flex-1 flex-col gap-1.5 px-3 pt-3">
        <span className="flex justify-end">
          <span
            className="block h-3 w-[38%] rounded-full"
            style={{ backgroundColor: colors.messageSurface }}
          />
        </span>
        {line("62%")}
        {line("48%")}
        <span
          className="absolute inset-x-3 bottom-2.5 flex h-4 items-center justify-end rounded-pill px-1"
          style={{ backgroundColor: colors.surfaceRaised, border: `1px solid ${colors.input}` }}
        >
          <span
            className="block size-2.5 rounded-full"
            style={{ backgroundColor: colors.messageAction }}
          />
        </span>
      </span>
    </span>
  );
}

export function SchemePicker({
  theme,
  scheme,
  onSelect,
  compact = false,
}: {
  theme: ThemeDefinition;
  scheme: ColorScheme;
  onSelect: (scheme: ColorScheme) => void;
  compact?: boolean;
}) {
  const light = getThemeColorsForAppearance(theme, "light");
  const dark = getThemeColorsForAppearance(theme, "dark");
  if (!light || !dark) {
    return (
      <p className={cn("text-sm text-muted-foreground", compact && "px-4")}>
        {theme.label} only supports {theme.appearance} mode.
      </p>
    );
  }
  return (
    <div className={cn("grid grid-cols-3", compact ? "gap-2" : "gap-3")}>
      {(["system", "light", "dark"] as const).map((mode) => (
        <SchemeCard
          key={mode}
          scheme={mode}
          selected={scheme === mode}
          light={light}
          dark={dark}
          compact={compact}
          onSelect={() => onSelect(mode)}
        />
      ))}
    </div>
  );
}

function SchemeCard({
  scheme,
  selected,
  light,
  dark,
  onSelect,
  compact = false,
}: {
  scheme: ColorScheme;
  selected: boolean;
  light: ThemeColors;
  dark: ThemeColors;
  onSelect: () => void;
  compact?: boolean;
}) {
  const label = scheme === "system" ? "System" : scheme === "light" ? "Light" : "Dark";
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "flex cursor-pointer flex-col items-center gap-2 rounded-2xl border p-2 pb-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
        compact && "items-stretch gap-1.5 p-1.5 pb-2",
        selected
          ? "border-foreground/20 bg-row-highlight text-foreground"
          : "border-border/60 bg-card text-muted-foreground hover:border-input hover:text-foreground",
      )}
    >
      <span
        className={cn(
          "relative block w-full overflow-hidden rounded-lg border border-border/60",
          compact ? "h-16" : "aspect-[16/10]",
        )}
      >
        {scheme === "system" ? (
          <>
            <span className="absolute inset-0">
              <MiniWindow colors={light} />
            </span>
            <span className="absolute inset-0 [clip-path:inset(0_0_0_50%)]">
              <MiniWindow colors={dark} />
            </span>
          </>
        ) : (
          <MiniWindow colors={scheme === "light" ? light : dark} />
        )}
      </span>
      <span
        className={cn(
          "flex items-center justify-center gap-1.5",
          compact && "min-h-6 justify-start px-2.5",
          selected && !compact && "font-medium",
        )}
      >
        {label}
        {selected ? <CheckIcon aria-hidden className="size-3.5" /> : null}
      </span>
    </button>
  );
}

export function ThemeCard({
  theme,
  selected,
  onPick,
  actions,
}: {
  theme: ThemeDefinition;
  selected: boolean;
  onPick: () => void;
  actions?: ReactNode;
}) {
  const light = getThemeColorsForAppearance(theme, "light");
  const dark = getThemeColorsForAppearance(theme, "dark");
  return (
    <div className="group/theme relative">
      <button
        type="button"
        aria-label={`Use ${theme.label}`}
        aria-pressed={selected}
        onClick={onPick}
        className={cn(
          "flex w-full cursor-pointer flex-col gap-1.5 rounded-2xl border p-1.5 pb-2 outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
          selected
            ? "border-foreground/20 bg-row-highlight"
            : "border-border/60 bg-card hover:border-input",
        )}
      >
        <span className="relative block h-16 w-full overflow-hidden rounded-lg border border-border/60">
          {light && dark ? (
            <>
              <span className="absolute inset-0 dark:hidden">
                <MiniWindow colors={light} />
              </span>
              <span className="absolute inset-0 hidden dark:block">
                <MiniWindow colors={dark} />
              </span>
            </>
          ) : (
            <MiniWindow colors={theme.colors} />
          )}
        </span>
        <span
          className={cn(
            "flex min-h-6 w-full items-center gap-1.5 px-2.5 text-sm text-foreground",
            actions && "pe-7",
          )}
        >
          <span className="truncate">{theme.label}</span>
          {selected ? <CheckIcon aria-hidden className="size-3.5 shrink-0" /> : null}
        </span>
      </button>
      {actions ? (
        <span className="absolute end-2 bottom-2.5 flex opacity-0 group-focus-within/theme:opacity-100 group-hover/theme:opacity-100 has-data-popup-open:opacity-100">
          {actions}
        </span>
      ) : null}
    </div>
  );
}
