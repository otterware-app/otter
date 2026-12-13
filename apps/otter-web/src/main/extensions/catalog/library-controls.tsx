import { ChevronDownIcon, ListFilterIcon } from "lucide-react";
import { Button } from "@otter/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@otter/ui/components/dropdown-menu";
import { DirectorySearch } from "../../settings/directory-search";
import { Toggle, ToggleGroup } from "@otter/ui/components/toggle-group";
import { filters, initialBrowse, type Browse, type library } from "./library";

export function LibraryControls({
  browse,
  onChange,
  results,
  open,
}: {
  browse: Browse;
  onChange(next: Browse): void;
  results: ReturnType<typeof library>;
  open(id: string): void;
}) {
  const { query, filter } = browse;
  const { collections, selected, searching, shown } = results;
  const search = (next: string, type = filter) =>
    onChange({
      query: next,
      filter: type,
      page: 0,
      collection: searching && (next.trim() || type.keys.length) ? browse.collection : undefined,
    });
  const first = shown[0];
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <DirectorySearch
          label="Search extensions"
          placeholder="Search extensions or actions"
          query={query}
          onChange={search}
          onResetFilter={filter.keys.length ? () => onChange(initialBrowse) : undefined}
          onOpen={
            searching && first
              ? () => open("entry" in first ? first.entry.id : first.builtIn.manifest.id)
              : undefined
          }
        />
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                className="h-9 max-w-[46%] gap-2 px-3"
                aria-label={"Filter by type, " + filter.label}
              >
                <ListFilterIcon className="size-4" />
                <span className="truncate">{filter.label}</span>
                <ChevronDownIcon className="size-3.5 text-muted-foreground" />
              </Button>
            }
          />
          <DropdownMenuContent align="end">
            <DropdownMenuRadioGroup
              value={filter.label}
              onValueChange={(label) => {
                const next = filters.find((option) => option.label === label);
                if (next) search(query, next);
              }}
            >
              {filters.map(({ label }) => (
                <DropdownMenuRadioItem key={label} value={label}>
                  {label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {collections.length > 1 ? (
        <ToggleGroup
          aria-label="Browse extensions"
          value={[selected]}
          className="max-w-full flex-wrap"
          onValueChange={([value]) => {
            const next = collections.find(({ name }) => name === value);
            if (next) onChange({ ...browse, collection: next.name, page: 0 });
          }}
        >
          {collections.map(({ name, count }) => (
            <Toggle
              key={name}
              value={name}
              aria-label={name}
              className="h-7 gap-1.5 px-3 text-body"
            >
              {name}
              {searching || name === "Updates" || (name === "Installed" && count > 0) ? (
                <span className="text-xs tabular-nums text-muted-foreground">{count}</span>
              ) : null}
            </Toggle>
          ))}
        </ToggleGroup>
      ) : null}
    </div>
  );
}
