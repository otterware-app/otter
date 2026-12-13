import {
  getThemeColorsForAppearance,
  type ThemeAppearance,
  type ThemeColors,
  type ThemeDefinition,
} from "@otter/shared/themes";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import type { CSSProperties, ReactNode } from "react";
import { themeColors } from "../../theme/apply-theme";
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

export function SchemeCard({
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
        "flex cursor-pointer flex-col items-center gap-2 rounded-xl border bg-card p-2 pb-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
        compact && "items-stretch gap-1.5 p-1.5 pb-2",
        selected
          ? "border-focus-ring text-foreground ring-1 ring-focus-ring"
          : "border-border/60 text-muted-foreground hover:border-input hover:text-foreground",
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
          compact && "flex min-h-6 items-center px-2.5",
          selected && !compact && "font-medium",
        )}
      >
        {label}
      </span>
    </button>
  );
}

function ThemeHalf({
  theme,
  mode,
  side,
  picked,
  onPick,
}: {
  theme: ThemeDefinition;
  mode: ThemeAppearance;
  side: "start" | "end" | "full";
  picked: boolean;
  onPick: () => void;
}) {
  return (
    <HintTooltip label={mode === "light" ? "Use for light mode" : "Use for dark mode"}>
      <button
        type="button"
        aria-label={`Use ${theme.label} for ${mode} mode`}
        aria-pressed={picked}
        onClick={(e) => {
          e.stopPropagation();
          onPick();
        }}
        className={cn(
          "group/half relative min-w-0 flex-1 cursor-pointer overflow-hidden outline-none focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-focus-ring",
          side !== "end" && "rounded-s-[calc(var(--radius-lg)-1px)]",
          side !== "start" && "rounded-e-[calc(var(--radius-lg)-1px)]",
        )}
      >
        <span
          className={cn(
            "absolute inset-y-0 block",
            side === "full" ? "inset-x-0" : "w-[200%]",
            side === "end" && "right-0",
          )}
        >
          <MiniWindow colors={themeColors(theme.id, mode)} />
        </span>
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-0 rounded-[inherit]",
            picked
              ? "shadow-[inset_0_0_0_2px_var(--ring)]"
              : "group-hover/half:shadow-[inset_0_0_0_2px_color-mix(in_srgb,var(--ring)_45%,transparent)]",
          )}
        />
      </button>
    </HintTooltip>
  );
}

export function ThemeCard({
  theme,
  pickedModes,
  onPick,
  actions,
}: {
  theme: ThemeDefinition;
  pickedModes: ThemeAppearance[];
  onPick: (modes: ThemeAppearance[]) => void;
  actions?: ReactNode;
}) {
  const active = pickedModes.length > 0;
  const modes = (["light", "dark"] as const).filter((mode) =>
    getThemeColorsForAppearance(theme, mode),
  );
  const label =
    modes.length > 1
      ? `Use ${theme.label} for light and dark mode`
      : `Use ${theme.label} for ${modes[0]} mode`;
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={label}
      onClick={() => onPick([...modes])}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onPick([...modes]);
        }
      }}
      className={cn(
        "group/theme flex cursor-pointer flex-col gap-1.5 rounded-xl border bg-card p-1.5 pb-2 outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
        active ? "border-foreground/25" : "border-border/60 hover:border-input",
      )}
    >
      <span className="flex h-16 overflow-hidden rounded-lg border border-border/60">
        {modes.map((mode) => (
          <ThemeHalf
            key={mode}
            theme={theme}
            mode={mode}
            side={modes.length === 1 ? "full" : mode === "light" ? "start" : "end"}
            picked={pickedModes.includes(mode)}
            onPick={() => onPick([mode])}
          />
        ))}
      </span>
      <div className="flex min-h-6 items-center gap-2 px-2.5">
        <span className="min-w-0 flex-1 truncate text-sm text-foreground">{theme.label}</span>
        {actions ? (
          <span
            className="-me-1.5 flex shrink-0 items-center gap-0.5 opacity-0 group-focus-within/theme:opacity-100 group-hover/theme:opacity-100 has-data-popup-open:opacity-100"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            {actions}
          </span>
        ) : null}
      </div>
    </div>
  );
}
