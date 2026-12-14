import { ZapIcon } from "lucide-react";
import { currentChoice, traitsLabel } from "../../client/model-picker.ts";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import { type ProviderModelOption } from "../../client/api.ts";
import { COMPOSER_CONTROL, ComposerControlChevron, closeFocus } from "./picker-controls";

function DefaultBadge() {
  return (
    <span className="ms-1 inline-flex h-4.5 items-center rounded-sm border border-border px-1 align-middle text-2xs font-medium text-foreground/80">
      Default
    </span>
  );
}

export function TraitsPicker({
  options,
  values,
  onChange,
  returnFocus,
  className,
}: {
  options: ProviderModelOption[];
  values: Partial<Record<ProviderModelOption["id"], string>>;
  onChange: (id: ProviderModelOption["id"], value: string) => void;
  returnFocus?: () => void;
  className?: string;
}) {
  if (options.length === 0) return null;
  const { label, fast, accessible } = traitsLabel(options, values);

  return (
    <DropdownMenu>
      <HintTooltip label={accessible}>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              aria-label={accessible}
              className={cn(
                COMPOSER_CONTROL,
                "min-w-0 max-w-40 shrink justify-start overflow-hidden sm:max-w-48",
                className,
              )}
            />
          }
        >
          <span className="flex w-full min-w-0 items-center gap-1.5">
            {fast ? (
              <ZapIcon
                aria-hidden
                data-composer-control-icon
                className="size-4 shrink-0 fill-current text-foreground opacity-80"
              />
            ) : null}
            <span className="min-w-0 truncate">{label}</span>
            <ComposerControlChevron />
          </span>
        </DropdownMenuTrigger>
      </HintTooltip>
      <DropdownMenuContent
        align="start"
        side="bottom"
        className="min-w-44"
        finalFocus={closeFocus(returnFocus)}
      >
        {options.map((option, index) => {
          const selected = currentChoice(option, values[option.id] ?? "");
          return (
            <div key={option.id}>
              {index > 0 ? <DropdownMenuSeparator /> : null}
              <div className="px-2 pb-1 pt-1.5 text-xs font-medium text-muted-foreground">
                {option.label}
              </div>
              <DropdownMenuRadioGroup
                aria-label={option.label}
                value={selected ?? null}
                onValueChange={(next) => onChange(option.id, next)}
              >
                {option.choices.map((choice) => (
                  <DropdownMenuRadioItem key={choice.id} value={choice.id}>
                    <span className="flex w-full min-w-0 flex-col">
                      <span className="min-w-0 truncate">
                        {choice.label}
                        {choice.isDefault && choice.label !== "Default" ? <DefaultBadge /> : null}
                      </span>
                      {choice.description ? (
                        <span className="max-w-56 text-pretty text-xs text-faint-foreground">
                          {choice.description}
                        </span>
                      ) : null}
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </div>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
