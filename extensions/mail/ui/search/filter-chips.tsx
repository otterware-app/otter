import { XIcon } from "lucide-react";
import type { MailAccount } from "../../client/types.ts";
import { getAccountDisplayName } from "@otter/client/account-style";
import {
  clearDates,
  getOperator,
  rememberSearch,
  setOperator,
  timeLabel,
  toggleToken,
} from "../../client/gmail-query.ts";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { cn } from "@otter/ui/lib/utils";
import { useMailSearchProfile } from "../../client/search-profile.ts";
import { ContactField } from "./contact-field";
import { FilterMenu } from "./filter-menu";
import { activeMailboxes, searchFilters } from "./filters";
import { filterChip } from "@otter/ui/components/chip";

function ActivePill({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <button
      type="button"
      onClick={onRemove}
      className={cn(filterChip(true), "max-w-44 gap-1 pe-1.5")}
      aria-label={`Remove ${label} filter`}
    >
      <span className="min-w-0 truncate">{label}</span>
      <XIcon className="size-3 shrink-0 opacity-75" />
    </button>
  );
}

function FromChip({ query, onChange }: { query: string; onChange: (q: string) => void }) {
  const current = getOperator(query, "from");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={cn(filterChip(current !== null), "max-w-44")}>
        <span className="min-w-0 truncate">{current ? `From: ${current}` : "From"}</span>
        <span aria-hidden className="shrink-0 text-faint-foreground">
          ▾
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-64">
        <ContactField key={current} operator="from" query={query} onChange={onChange} />
        {current ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => onChange(setOperator(query, "from", null))}>
              Clear from
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ScopeChip({
  accounts,
  selected,
  onScope,
}: {
  accounts: MailAccount[];
  selected: MailAccount[];
  onScope: (ids: string[]) => void;
}) {
  if (accounts.length < 2) return null;
  const all = selected.length === accounts.length;
  const label = all ? "All accounts" : selected[0] ? getAccountDisplayName(selected[0]) : "Account";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className={cn(filterChip(!all), "max-w-40")}>
        <span className="min-w-0 truncate">{label}</span>
        <span aria-hidden className="shrink-0 text-faint-foreground">
          ▾
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem onClick={() => onScope(accounts.map((a) => a.id))}>
          All accounts
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {accounts.map((a) => (
          <DropdownMenuItem key={a.id} onClick={() => onScope([a.id])}>
            {a.email}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function FilterChips({
  query,
  accounts,
  scope,
  onScope,
  onChange,
}: {
  query: string;
  accounts: MailAccount[];
  scope: string[];
  onScope: (ids: string[]) => void;
  onChange: (q: string) => void;
}) {
  const owner = useMailSearchProfile()?.userId;
  const { selected, stars, important } = activeMailboxes(accounts, scope);
  const filters = searchFilters(query, stars, important);
  const toFilter = getOperator(query, "to");
  const dateFilter = timeLabel(query);
  const inFilter = getOperator(query, "in");
  const applyFilter = (next: string) => {
    onChange(next);
    rememberSearch(next, owner);
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5 px-3 pb-1.5 pt-2">
      <ScopeChip accounts={accounts} selected={selected} onScope={onScope} />
      <FromChip query={query} onChange={applyFilter} />
      {filters.map(({ token, label, active }) =>
        active ? (
          <ActivePill
            key={token}
            label={label}
            onRemove={() => onChange(toggleToken(query, token))}
          />
        ) : null,
      )}
      {toFilter ? (
        <ActivePill
          label={`To: ${toFilter}`}
          onRemove={() => onChange(setOperator(query, "to", null))}
        />
      ) : null}
      {dateFilter ? (
        <ActivePill label={dateFilter} onRemove={() => onChange(clearDates(query))} />
      ) : null}
      {inFilter ? (
        <ActivePill
          label={inFilter === "anywhere" ? "Spam & Trash" : `In: ${inFilter}`}
          onRemove={() => onChange(setOperator(query, "in", null))}
        />
      ) : null}

      <FilterMenu query={query} filters={filters} onChange={applyFilter} />
    </div>
  );
}
