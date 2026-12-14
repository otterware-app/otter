import { useState, type ReactNode } from "react";
import { CheckIcon, EllipsisIcon, Settings2Icon } from "lucide-react";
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

export function MoreModules({
  modules,
  more,
  active,
  shortcut,
  dots,
  onSelect,
  onManage,
}: {
  modules: readonly AppModule[];
  more: readonly AppModule[];
  active: Mode | null;
  shortcut: (module: AppModule) => ReactNode;
  dots: Partial<Record<Mode, boolean | "attention">>;
  onSelect: (mode: Mode) => void;
  onManage: () => void;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const toggle = (show: boolean) => {
    setOpen(show);
    if (!show) setQuery("");
  };
  const indicators = more.filter((m) => m.mode !== active).map((m) => dots[m.mode]);
  const matches = query.trim() ? filterModules(modules, query) : more;

  return (
    <Popover open={open} onOpenChange={toggle}>
      <PopoverTrigger
        render={
          <SidebarRailButton
            label="More modules"
            icon={<EllipsisIcon />}
            selected={open}
            dot={indicators.includes("attention") ? "attention" : indicators.some(Boolean)}
          />
        }
      />
      <PopoverPopup
        side="right"
        width="md"
        padding="none"
        sideOffset={10}
        aria-label="More modules"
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
                ) : dots[module.mode] ? (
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
            className="w-full justify-start gap-2.5 rounded-xl hover:bg-primary/15 margin:hover:bg-accent-surface"
            variant="ghost"
            onClick={() => {
              toggle(false);
              onManage();
            }}
          >
            <Settings2Icon />
            Manage modules
          </Button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
