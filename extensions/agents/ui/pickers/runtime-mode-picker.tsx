import { useState } from "react";
import { RUNTIME_MODES, runtimeModeOf } from "../../client/model-picker.ts";
import { useCommandHandlers } from "@otter/otter-web/extension-kit/keybindings/dispatch";
import { ShortcutText } from "@otter/otter-web/extension-kit/keybindings/store";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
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
      <HintTooltip label="Access mode" hint={<ShortcutText command="composer.mode" />}>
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
      <DropdownMenuContent
        align="start"
        side="top"
        sideOffset={6}
        finalFocus={closeFocus(returnFocus)}
      >
        <DropdownMenuRadioGroup
          value={current.value}
          onValueChange={(next) => {
            const selected = modes.find((option) => option.value === next);
            if (selected) onChange(selected.value);
          }}
        >
          {modes.map((option) => {
            const OptionIcon = RUNTIME_MODE_ICONS[option.value];
            return (
              <DropdownMenuRadioItem key={option.value} value={option.value}>
                <span className="flex items-center gap-2">
                  <OptionIcon aria-hidden className="size-4" />
                  {option.label}
                </span>
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
