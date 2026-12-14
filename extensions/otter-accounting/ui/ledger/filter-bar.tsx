import { Button, IconButton } from "@otter/ui/components/button";
import { filterChip } from "@otter/ui/components/chip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { SearchField } from "@otter/ui/components/search-field";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import { ArrowUpDownIcon, ChevronDownIcon } from "lucide-react";
import type { Category } from "../../shared/api";
import {
  NO_FILTERS,
  PERIODS,
  SORTS,
  categoryLabel,
  filtered,
  type Filters,
  type Period,
} from "../../shared/filters";
import { CategoryPicker } from "../category-picker";
import { setFilters, useFilters } from "../place";

export function FilterBar({
  workspace,
  categories,
}: {
  workspace: string;
  categories: Category[];
}) {
  const f = useFilters(workspace);
  const uncategorized = f.category === "none";
  const update = (patch: Partial<Filters>) => setFilters(workspace, patch);
  return (
    <div className="flex shrink-0 flex-wrap items-start gap-workspace px-4 py-(--workspace-gap)">
      <SearchField
        size="sm"
        value={f.q}
        placeholder="Search entries"
        aria-label="Search entries"
        className="w-full @min-[56rem]/ledger:w-56"
        onChange={(e) => update({ q: e.target.value })}
      />
      <div className="flex min-h-7 min-w-0 flex-1 flex-wrap items-center gap-workspace">
        <DropdownMenu>
          <DropdownMenuTrigger className={filterChip(f.period !== "all")}>
            {PERIODS[f.period]}
            <ChevronDownIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-44">
            <DropdownMenuRadioGroup
              aria-label="Period"
              value={f.period}
              onValueChange={(period: Period) => update({ period })}
            >
              {Object.entries(PERIODS).map(([period, label]) => (
                <DropdownMenuRadioItem key={period} value={period}>
                  {label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <CategoryPicker
          categories={categories}
          value={f.category}
          none="Any category"
          onPick={(id) => update({ category: id })}
        >
          <button
            type="button"
            className={cn(filterChip(f.category !== null && !uncategorized), "min-w-0 shrink")}
          >
            <span className="truncate">{categoryLabel(categories, f.category) ?? "Category"}</span>
            <ChevronDownIcon />
          </button>
        </CategoryPicker>
        <button
          type="button"
          aria-pressed={uncategorized}
          className={filterChip(uncategorized)}
          onClick={() => update({ category: uncategorized ? null : "none" })}
        >
          Uncategorized
        </button>
        <button
          type="button"
          aria-pressed={f.direction === "in"}
          className={filterChip(f.direction === "in")}
          onClick={() => update({ direction: f.direction === "in" ? null : "in" })}
        >
          Money in
        </button>
        <button
          type="button"
          aria-pressed={f.direction === "out"}
          className={filterChip(f.direction === "out")}
          onClick={() => update({ direction: f.direction === "out" ? null : "out" })}
        >
          Money out
        </button>
        <button
          type="button"
          aria-pressed={f.unproven}
          className={filterChip(f.unproven)}
          onClick={() => update({ unproven: !f.unproven })}
        >
          No proof
        </button>
        {filtered(f) ? (
          <Button
            size="xs"
            variant="ghost-muted"
            className="rounded-pill"
            onClick={() => update({ ...NO_FILTERS, sort: f.sort })}
          >
            Clear
          </Button>
        ) : null}
      </div>
      <DropdownMenu>
        <HintTooltip label="Sort">
          <DropdownMenuTrigger
            render={
              <IconButton label="Sort" className="rounded-pill data-popup-open:control-pressed" />
            }
          >
            <ArrowUpDownIcon />
          </DropdownMenuTrigger>
        </HintTooltip>
        <DropdownMenuContent align="end" className="min-w-44">
          <DropdownMenuLabel>Sort by</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup
            aria-label="Sort by"
            value={f.sort}
            onValueChange={(sort: Filters["sort"]) => update({ sort })}
          >
            {Object.entries(SORTS).map(([sort, label]) => (
              <DropdownMenuRadioItem key={sort} value={sort}>
                {label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
