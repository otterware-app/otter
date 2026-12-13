import { useState } from "react";
import { RUNTIME_MODES, runtimeModeOf } from "../../client/model-picker.ts";
import { useCommandHandlers } from "@otter/otter-web/extension-kit/keybindings/dispatch";
import { ShortcutText } from "@otter/otter-web/extension-kit/keybindings/store";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import { type RuntimeMode } from "../../client/api.ts";
import { COMPOSER_CONTROL, ComposerControlChevron, closeFocus } from "./picker-controls";
import { RUNTIME_MODE_ICONS } from "./runtime-modes";

export function RuntimeModePicker({
  value,
  modes,
  onChange,
  returnFocus,
}: {
  value: RuntimeMode;
  modes: typeof RUNTIME_MODES;
  onChange: (mode: RuntimeMode) => void;
  returnFocus?: () => void;
}) {
  const [open, setOpen] = useState(false);
  useCommandHandlers({ "composer.mode": () => setOpen((o) => !o) });
  const current = runtimeModeOf(value, modes);
  const Icon = RUNTIME_MODE_ICONS[current.value];
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <HintTooltip label={current.description} hint={<ShortcutText command="composer.mode" />}>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              aria-label="Runtime mode"
              className={cn(COMPOSER_CONTROL, "shrink-0")}
            />
          }
        >
          <Icon aria-hidden data-composer-control-icon className="size-4 shrink-0" />
          <span>{current.label}</span>
          <ComposerControlChevron />
        </DropdownMenuTrigger>
      </HintTooltip>
      <DropdownMenuContent align="start" side="bottom" finalFocus={closeFocus(returnFocus)}>
        {modes.map((option) => {
          const OptionIcon = RUNTIME_MODE_ICONS[option.value];
          return (
            <DropdownMenuItem
              key={option.value}
              onClick={() => onChange(option.value)}
              className={cn(
                "min-w-64",
                option.value === value && "bg-foreground/[0.08] text-foreground",
              )}
            >
              <div className="grid min-w-0 flex-1 gap-0.5">
                <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                  <OptionIcon className="size-3.5 shrink-0 text-muted-foreground" />
                  {option.label}
                </span>
                <span className="text-xs leading-4 text-muted-foreground">
                  {option.description}
                </span>
              </div>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
