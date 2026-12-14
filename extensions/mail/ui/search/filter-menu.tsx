import { useState } from "react";
import { CalendarIcon, FolderIcon, PlusIcon, UserIcon } from "lucide-react";
import { TIME_PRESETS, clearDates, setOperator, toggleToken } from "../../client/gmail-query.ts";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { Button } from "@otter/ui/components/button";
import { FIELD } from "./styles";
import { filterChip } from "@otter/ui/components/chip";
import { ContactField } from "./contact-field";
import { type searchFilters, queryDate, withDates } from "./filters";

const FOLDER_FILTERS = [
  { label: "Inbox", value: "inbox" },
  { label: "Sent", value: "sent" },
  { label: "Drafts", value: "drafts" },
  { label: "Spam & Trash", value: "anywhere" },
] as const;

type FilterProps = { query: string; onChange: (q: string) => void };

function CustomDates({ query, onChange }: FilterProps) {
  const [after, setAfter] = useState(() => queryDate(query, "after"));
  const [before, setBefore] = useState(() => queryDate(query, "before"));
  return (
    <div
      className="flex w-52 flex-col gap-1.5 p-2"
      onKeyDown={(e) => {
        if (e.key !== "Escape") e.stopPropagation();
      }}
    >
      <span className="text-xs text-muted-foreground">Custom range</span>
      <input
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        type="date"
        className={FIELD}
        value={after}
        onChange={(e) => setAfter(e.target.value)}
        aria-label="After"
      />
      <input
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        type="date"
        className={FIELD}
        value={before}
        onChange={(e) => setBefore(e.target.value)}
        aria-label="Before"
      />
      <Button
        size="xs"
        variant="outline"
        disabled={!after && !before}
        onClick={() => onChange(withDates(query, after, before))}
      >
        Apply
      </Button>
    </div>
  );
}

export function FilterMenu({
  query,
  onChange,
  filters,
}: FilterProps & { filters: ReturnType<typeof searchFilters> }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={filterChip(false)}>
        <PlusIcon className="size-3" />
        Filter
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-52">
        {filters.map(({ label, token, active, hidden }) =>
          hidden ? null : (
            <DropdownMenuCheckboxItem
              key={token}
              checked={active}
              onCheckedChange={() => onChange(toggleToken(query, token))}
            >
              {label}
            </DropdownMenuCheckboxItem>
          ),
        )}
        <DropdownMenuSeparator />
        <DropdownMenuSub label="To" icon={<UserIcon className="size-3.5 text-muted-foreground" />}>
          <div className="w-60">
            <ContactField operator="to" query={query} onChange={onChange} />
          </div>
        </DropdownMenuSub>
        <DropdownMenuSub
          label="Date"
          icon={<CalendarIcon className="size-3.5 text-muted-foreground" />}
        >
          <DropdownMenuItem onClick={() => onChange(clearDates(query))}>Any time</DropdownMenuItem>
          {TIME_PRESETS.map((p) => (
            <DropdownMenuItem
              key={p.value}
              onClick={() => onChange(`${clearDates(query)} ${p.value}`.trim())}
            >
              {p.label}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <CustomDates key={query} query={query} onChange={onChange} />
        </DropdownMenuSub>
        <DropdownMenuSub
          label="Where"
          icon={<FolderIcon className="size-3.5 text-muted-foreground" />}
        >
          <DropdownMenuItem onClick={() => onChange(setOperator(query, "in", null))}>
            All mail
          </DropdownMenuItem>
          {FOLDER_FILTERS.map((f) => (
            <DropdownMenuItem
              key={f.value}
              onClick={() => onChange(setOperator(query, "in", f.value))}
            >
              {f.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
