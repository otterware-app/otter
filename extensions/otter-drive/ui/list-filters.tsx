import { useSyncExternalStore } from "react";
import { ArchiveIcon, ArrowUpDownIcon, CheckIcon, ChevronDownIcon, ClockIcon } from "lucide-react";
import { IconButton } from "@otter/ui/components/button";
import { chipVariants } from "@otter/ui/components/chip";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";

import { KINDS, NO_FILTERS, SORTS, type Filters, type Kind, type Sort } from "../shared/documents";
import { KIND_ICONS } from "./document-thumbnail";

let filters: Filters = NO_FILTERS;
const listeners = new Set<() => void>();

export function setFilters(patch: Partial<Filters>) {
  filters = { ...filters, ...patch };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useFilters() {
  return useSyncExternalStore(subscribe, () => filters);
}

const chip = (on: boolean) =>
  cn(
    chipVariants({ size: "sm" }),
    "cursor-pointer gap-1 text-xs font-medium",
    on
      ? "border-transparent bg-sidebar-row-selected text-sidebar-foreground"
      : "border-sidebar-border text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
  );

function Tick({ on }: { on: boolean }) {
  return <span className="flex w-4">{on ? <CheckIcon className="size-4" /> : null}</span>;
}

export function ListFilters({
  filters,
  sharedWithMe,
}: {
  filters: Filters;
  sharedWithMe: boolean;
}) {
  return (
    <div className="no-drag scroll-fade-x -mx-(--sidebar-content-inset) flex gap-1.5 overflow-x-auto px-(--sidebar-content-inset) [scrollbar-width:none]">
      <DropdownMenu>
        <DropdownMenuTrigger className={chip(filters.kind !== null)}>
          {filters.kind ? KINDS[filters.kind].label : "Type"}
          <ChevronDownIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-44">
          <DropdownMenuItem
            icon={<Tick on={filters.kind === null} />}
            onClick={() => setFilters({ kind: null })}
          >
            Any type
          </DropdownMenuItem>
          {(Object.keys(KINDS) as Kind[]).map((k) => {
            const { label } = KINDS[k];
            const Icon = KIND_ICONS[k];
            return (
              <DropdownMenuItem
                key={k}
                icon={
                  <>
                    <Tick on={filters.kind === k} />
                    <Icon className="size-4 text-muted-foreground" />
                  </>
                }
                onClick={() => setFilters({ kind: k })}
              >
                {label}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
      <button
        type="button"
        aria-pressed={filters.recent}
        className={chip(filters.recent)}
        onClick={() => setFilters({ recent: !filters.recent })}
      >
        <ClockIcon />
        Updated this week
      </button>
      {sharedWithMe ? null : (
        <button
          type="button"
          aria-pressed={filters.archived}
          className={chip(filters.archived)}
          onClick={() => setFilters({ archived: !filters.archived })}
        >
          <ArchiveIcon />
          Archived
        </button>
      )}
    </div>
  );
}

export function SortMenu({ sort }: { sort: Sort }) {
  return (
    <DropdownMenu>
      <HintTooltip label="Sort">
        <DropdownMenuTrigger render={<IconButton label="Sort" className="no-drag" />}>
          <ArrowUpDownIcon />
        </DropdownMenuTrigger>
      </HintTooltip>
      <DropdownMenuContent align="end" className="min-w-44">
        <DropdownMenuLabel>Sort by</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {(Object.keys(SORTS) as Sort[]).map((k) => (
          <DropdownMenuItem
            key={k}
            icon={<Tick on={sort === k} />}
            onClick={() => setFilters({ sort: k })}
          >
            {SORTS[k]}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
