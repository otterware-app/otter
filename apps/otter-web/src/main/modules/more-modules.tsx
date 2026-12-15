import { useState, type ReactNode } from "react";
import {
  CheckIcon,
  ChevronDownIcon,
  EllipsisIcon,
  LayoutGridIcon,
  Settings2Icon,
  SettingsIcon,
} from "lucide-react";
import { Button } from "@otter/ui/components/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@otter/ui/components/command";
import { Popover, PopoverPopup, PopoverTrigger } from "@otter/ui/components/popover";
import { SidebarRailButton } from "@otter/ui/components/sidebar";
import { cn } from "@otter/ui/lib/utils";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { shortcutText } from "../keybindings/keys";
import { PLACE } from "../place-menu";
import { filterModules } from "./directory";
import type { AppModule } from "./types";

export function ModuleMark({ module, selected }: { module: AppModule; selected: boolean }) {
  if (!module.owner.permissions) return <module.Icon selected={selected} />;
  const words = module.manifest.title.match(/[\p{L}\p{N}]+/gu);
  if (!words) return <module.Icon selected={selected} />;
  const initials = words
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join("");
  return (
    <span aria-hidden className="w-5 truncate text-center text-xs font-semibold uppercase">
      {initials}
    </span>
  );
}

type Mode = AppModule["mode"];

export function ModuleMenu({
  modules,
  overflow,
  workspaceName,
  active,
  shortcut,
  dots,
  onSelect,
  onManage,
  onSettings,
  update,
}: {
  modules: readonly AppModule[];
  overflow?: readonly AppModule[];
  workspaceName?: string;
  active: Mode | null;
  shortcut: (module: AppModule) => ReactNode;
  dots?: Partial<Record<Mode, boolean | "attention">>;
  onSelect: (mode: Mode) => void;
  onManage: () => void;
  onSettings?: () => void;
  update?: ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const toggle = (show: boolean) => {
    setOpen(show);
    if (!show) setQuery("");
  };
  const current = modules.find((module) => module.mode === active);
  const items = overflow ?? modules;
  const indicators = items.filter((m) => m.mode !== active).map((m) => dots?.[m.mode]);
  const attention = indicators.includes("attention");
  const indicator =
    dots && (update || indicators.some(Boolean)) ? (
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute end-0 top-0 size-1.5 rounded-full",
          attention ? "bg-warning" : "bg-foreground",
        )}
      />
    ) : null;
  const label = overflow ? "More modules" : "Modules";
  const matches = query.trim() ? filterModules(modules, query) : items;

  return (
    <Popover open={open} onOpenChange={toggle}>
      {!overflow ? (
        <HintTooltip label={workspaceName ? `Modules · ${workspaceName}` : label} side="bottom">
          <PopoverTrigger
            render={
              <Button
                aria-label={label}
                aria-description={workspaceName}
                variant="ghost-muted"
                size={workspaceName ? "sm" : "icon-sm"}
                className={cn(
                  "no-drag pointer-events-auto relative h-(--workspace-titlebar-control-size)",
                  workspaceName
                    ? "max-w-(--workspace-menu-width) gap-1 px-1"
                    : "w-(--workspace-titlebar-control-size)",
                  open && "bg-accent-surface text-foreground",
                )}
              />
            }
          >
            {current ? (
              <span className="grid size-4 shrink-0 place-items-center [&_svg]:size-4">
                <ModuleMark module={current} selected={false} />
              </span>
            ) : (
              <LayoutGridIcon className="size-4" />
            )}
            {workspaceName ? (
              <>
                <span className={cn("relative min-w-0", indicator && "pe-2")}>
                  <span className="block truncate text-body font-medium text-foreground/90">
                    {workspaceName}
                  </span>
                  {indicator}
                </span>
                <ChevronDownIcon className="size-3" />
              </>
            ) : (
              indicator
            )}
          </PopoverTrigger>
        </HintTooltip>
      ) : (
        <PopoverTrigger
          render={
            <SidebarRailButton
              label={label}
              icon={<EllipsisIcon />}
              selected={open}
              dot={attention ? "attention" : indicators.some(Boolean)}
            />
          }
        />
      )}
      <PopoverPopup
        side={overflow ? "right" : "bottom"}
        align={overflow ? "center" : "start"}
        width={overflow ? "md" : "sm"}
        padding="none"
        sideOffset={10}
        aria-label={label}
        data-own-escape=""
      >
        <Command
          items={modules}
          filteredItems={matches}
          itemToStringValue={(module: AppModule) => module.manifest.title}
          value={query}
          onValueChange={setQuery}
        >
          <CommandInput
            autoFocus
            placeholder="Search modules"
            aria-label="Search modules"
            className="text-sm"
          />
          <CommandEmpty>No matching modules</CommandEmpty>
          <CommandList className="max-h-80">
            {(module: AppModule) => (
              <CommandItem
                key={module.id}
                value={module}
                {...PLACE}
                onClick={() => {
                  toggle(false);
                  onSelect(module.mode);
                }}
              >
                <ModuleMark module={module} selected={module.mode === active} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{module.manifest.title}</span>
                  {module.owner.permissions ? (
                    <span className="block truncate text-xs text-muted-foreground">
                      {module.owner.id}
                    </span>
                  ) : null}
                </span>
                {module.mode === active ? (
                  <CheckIcon />
                ) : dots?.[module.mode] ? (
                  <span
                    className={cn(
                      "size-2 rounded-full",
                      dots[module.mode] === "attention" ? "bg-warning" : "bg-foreground",
                    )}
                  />
                ) : null}
                {shortcut(module)}
              </CommandItem>
            )}
          </CommandList>
        </Command>
        <div className="border-t border-border/50 p-(--menu-inset)">
          <Button
            className="w-full justify-start gap-2.5 rounded-xl hover:bg-row-highlight"
            variant="ghost"
            {...PLACE}
            onClick={() => {
              toggle(false);
              onManage();
            }}
          >
            <Settings2Icon />
            Manage modules
          </Button>
          {onSettings ? (
            <Button
              className="w-full justify-start gap-2.5 rounded-xl hover:bg-row-highlight"
              variant="ghost"
              {...PLACE}
              onClick={() => {
                toggle(false);
                onSettings();
              }}
            >
              <SettingsIcon />
              Settings
              <span className="ml-auto text-xs text-muted-foreground">{shortcutText("mod+,")}</span>
            </Button>
          ) : null}
          {update}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
