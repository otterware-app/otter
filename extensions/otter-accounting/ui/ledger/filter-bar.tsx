import { IconButton } from "@otter/ui/components/button";
import { chipVariants } from "@otter/ui/components/chip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { Input } from "@otter/ui/components/input";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import { ArrowUpDownIcon, CheckIcon, ChevronDownIcon, SearchIcon } from "lucide-react";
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

const chip = (on: boolean) =>
  cn(
    chipVariants({ size: "sm" }),
    "cursor-pointer gap-1 text-xs font-medium",
    on
      ? "border-transparent bg-foreground/[0.08] text-foreground"
      : "border-border text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
  );

function Tick({ on }: { on: boolean }) {
  return <span className="flex w-4">{on ? <CheckIcon className="size-4" /> : null}</span>;
}

export function FilterBar({
  workspace,
  categories,
}: {
  workspace: string;
  categories: Category[];
}) {
  const f = useFilters(workspace);
  const update = (patch: Partial<Filters>) => setFilters(workspace, patch);
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-4 pb-2.5">
      <div className="relative w-64">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          size="sm"
          value={f.q}
          placeholder="Search merchants, references, notes"
          aria-label="Search entries"
          className="pl-8"
          onChange={(e) => update({ q: e.target.value })}
        />
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger className={chip(f.period !== "all")}>
          {PERIODS[f.period]}
          <ChevronDownIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-44">
          {(Object.keys(PERIODS) as Period[]).map((p) => (
            <DropdownMenuItem
              key={p}
              icon={<Tick on={f.period === p} />}
              onClick={() => update({ period: p })}
            >
              {PERIODS[p]}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <CategoryPicker
        categories={categories}
        value={f.category}
        none="Any category"
        onPick={(id) => update({ category: id })}
      >
        <button type="button" className={chip(f.category !== null)}>
          {f.category === "none"
            ? "Uncategorized"
            : (categoryLabel(categories, f.category) ?? "Category")}
          <ChevronDownIcon />
        </button>
      </CategoryPicker>
      <button
        type="button"
        aria-pressed={f.category === "none"}
        className={chip(f.category === "none")}
        onClick={() => update({ category: f.category === "none" ? null : "none" })}
      >
        Uncategorized
      </button>
      <button
        type="button"
        aria-pressed={f.direction === "in"}
        className={chip(f.direction === "in")}
        onClick={() => update({ direction: f.direction === "in" ? null : "in" })}
      >
        Money in
      </button>
      <button
        type="button"
        aria-pressed={f.direction === "out"}
        className={chip(f.direction === "out")}
        onClick={() => update({ direction: f.direction === "out" ? null : "out" })}
      >
        Money out
      </button>
      <button
        type="button"
        aria-pressed={f.unproven}
        className={chip(f.unproven)}
        onClick={() => update({ unproven: !f.unproven })}
      >
        No proof
      </button>
      {filtered(f) ? (
        <button
          type="button"
          className="px-1.5 text-xs text-muted-foreground hover:text-foreground"
          onClick={() => update({ ...NO_FILTERS, sort: f.sort })}
        >
          Clear
        </button>
      ) : null}
      <span className="flex-1" />
      <DropdownMenu>
        <HintTooltip label="Sort">
          <DropdownMenuTrigger render={<IconButton label="Sort" />}>
            <ArrowUpDownIcon />
          </DropdownMenuTrigger>
        </HintTooltip>
        <DropdownMenuContent align="end" className="min-w-44">
          <DropdownMenuLabel>Sort by</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {(Object.keys(SORTS) as Filters["sort"][]).map((s) => (
            <DropdownMenuItem
              key={s}
              icon={<Tick on={f.sort === s} />}
              onClick={() => update({ sort: s })}
            >
              {SORTS[s]}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
