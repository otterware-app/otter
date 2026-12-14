import { useSyncExternalStore } from "react";
import { ArchiveIcon, ArrowUpDownIcon, ChevronDownIcon, ClockIcon } from "lucide-react";
import { IconButton } from "@otter/ui/components/button";
import { filterChip } from "@otter/ui/components/chip";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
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

export function ListFilters({
  filters,
  sharedWithMe,
}: {
  filters: Filters;
  sharedWithMe: boolean;
}) {
  return (
    <div className="no-drag @container/filters flex flex-wrap gap-workspace">
      <DropdownMenu>
        <DropdownMenuTrigger className={filterChip(filters.kind !== null)}>
          {filters.kind ? KINDS[filters.kind].label : "Type"}
          <ChevronDownIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-44">
          <DropdownMenuRadioGroup
            aria-label="File type"
            value={filters.kind ?? "all"}
            onValueChange={(kind: Kind | "all") =>
              setFilters({ kind: kind === "all" ? null : kind })
            }
          >
            <DropdownMenuRadioItem value="all">Any type</DropdownMenuRadioItem>
            {(Object.keys(KINDS) as Kind[]).map((kind) => {
              const Icon = KIND_ICONS[kind];
              return (
                <DropdownMenuRadioItem key={kind} value={kind}>
                  <span className="flex items-center gap-2">
                    <Icon className="size-4" />
                    {KINDS[kind].label}
                  </span>
                </DropdownMenuRadioItem>
              );
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <FilterToggle
        icon={ClockIcon}
        label="Updated this week"
        filter="recent"
        active={filters.recent}
      />
      {sharedWithMe ? null : (
        <FilterToggle
          icon={ArchiveIcon}
          label="Archived"
          filter="archived"
          active={filters.archived}
        />
      )}
    </div>
  );
}

function FilterToggle({
  icon: Icon,
  label,
  active,
  filter,
}: {
  icon: typeof ClockIcon;
  label: string;
  active: boolean;
  filter: "recent" | "archived";
}) {
  return (
    <HintTooltip label={label}>
      <button
        type="button"
        aria-label={label}
        aria-pressed={active}
        className={cn(
          filterChip(active),
          "justify-center @max-[20rem]/filters:w-6.5 @max-[20rem]/filters:px-0",
        )}
        onClick={() => setFilters({ [filter]: !active })}
      >
        <Icon />
        <span className="hidden @min-[20rem]/filters:inline">{label}</span>
      </button>
    </HintTooltip>
  );
}

export function SortMenu({ sort }: { sort: Sort }) {
  return (
    <DropdownMenu>
      <HintTooltip label="Sort">
        <DropdownMenuTrigger render={<IconButton label="Sort" />}>
          <ArrowUpDownIcon />
        </DropdownMenuTrigger>
      </HintTooltip>
      <DropdownMenuContent align="end" className="min-w-44">
        <DropdownMenuLabel>Sort by</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          aria-label="Sort by"
          value={sort}
          onValueChange={(sort: Sort) => setFilters({ sort })}
        >
          {Object.entries(SORTS).map(([key, label]) => (
            <DropdownMenuRadioItem key={key} value={key}>
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
