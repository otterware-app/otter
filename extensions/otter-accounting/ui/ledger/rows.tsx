import { Button } from "@otter/ui/components/button";
import { Checkbox } from "@otter/ui/components/checkbox";
import { cn } from "@otter/ui/lib/utils";
import { PaperclipIcon } from "lucide-react";
import {
  accountingApi,
  type Entry,
  type Account,
  type Category,
  type PendingLine,
  type Waiting,
} from "../../shared/api";
import { categoryLabel, shortDay } from "../../shared/filters";
import { useRefresh } from "../../shared/hooks";
import { formatMoney } from "../../shared/money";
import { useAccountingAction } from "../actions";
import { CategoryPicker } from "../category-picker";
import { Money } from "../money";

// Narrow (beside the browser panel), the account column goes and the rest tighten, so the
// description keeps its room.
export const COLUMNS =
  "grid grid-cols-[1.75rem_4rem_minmax(0,1fr)_8rem_7rem] items-center gap-3 @min-[56rem]/ledger:grid-cols-[1.75rem_5.5rem_minmax(0,1fr)_13rem_9rem_8.5rem]";
export const ACCOUNT = "hidden @min-[56rem]/ledger:block";
export const ROW_HEIGHT = 44;

export function RowsLoading() {
  return (
    <div className="flex flex-col">
      {["a", "b", "c", "d", "e", "f", "g", "h"].map((k) => (
        <div key={k} className={cn(COLUMNS, "px-4")} style={{ height: ROW_HEIGHT }}>
          <span />
          <span className="h-3 w-12 animate-pulse rounded bg-foreground/[0.06]" />
          <span className="h-3 w-2/3 animate-pulse rounded bg-foreground/[0.06]" />
          <span className="h-3 w-24 animate-pulse rounded bg-foreground/[0.06]" />
          <span className={ACCOUNT} />
          <span className="h-3 w-16 animate-pulse justify-self-end rounded bg-foreground/[0.06]" />
        </div>
      ))}
    </div>
  );
}

export function EntryRow({
  entry,
  top,
  open,
  selected,
  writable,
  categories,
  owed,
  accountName,
  onOpen,
  onToggle,
  onCategorize,
}: {
  entry: Entry;
  top: number;
  open: boolean;
  selected: boolean;
  writable: boolean;
  categories: Category[];
  /** Whose tab it is on. */
  owed: string | undefined;
  accountName: string | null;
  onOpen: () => void;
  onToggle: () => void;
  onCategorize: (id: string | null) => void;
}) {
  const title = entry.merchant ?? entry.counterparty ?? entry.description;
  const detail = [title === entry.description ? null : entry.description, entry.note]
    .filter(Boolean)
    .join(" · ");
  const category = entry.pairedWith
    ? "Transfer"
    : entry.splits.length
      ? `Split in ${entry.splits.length}`
      : (categoryLabel(categories, entry.categoryId) ?? (owed ? `Owed · ${owed}` : null));
  return (
    <div
      role="row"
      aria-selected={open}
      onClick={onOpen}
      className={cn(
        COLUMNS,
        "group absolute inset-x-0 cursor-pointer border-b border-border/40 px-4 text-sm",
        open
          ? "bg-row-highlight"
          : selected
            ? "bg-accent-surface hover:bg-row-highlight"
            : "hover:bg-accent-surface",
      )}
      style={{ top, height: ROW_HEIGHT }}
    >
      <span onClick={(e) => e.stopPropagation()}>
        {writable ? (
          <Checkbox
            aria-label="Select entry"
            checked={selected}
            onCheckedChange={onToggle}
            className={cn(
              !selected && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
            )}
          />
        ) : null}
      </span>
      <span className="text-muted-foreground tabular-nums">{shortDay(entry.bookedOn)}</span>
      <span className="flex min-w-0 flex-col leading-tight">
        <button
          type="button"
          className="truncate text-left font-medium text-foreground outline-none focus-visible:underline"
          onClick={(e) => {
            e.stopPropagation();
            onOpen();
          }}
        >
          {title}
          {entry.proofIds.length ? (
            <PaperclipIcon
              aria-label="Has proof"
              className="ml-1.5 inline size-3 text-muted-foreground"
            />
          ) : null}
        </button>
        {detail ? <span className="truncate text-xs text-muted-foreground">{detail}</span> : null}
      </span>
      <span className="min-w-0" onClick={(e) => e.stopPropagation()}>
        {writable && entry.splits.length === 0 && !entry.pairedWith ? (
          <CategoryPicker
            categories={categories}
            value={entry.categoryId}
            none="No category"
            onPick={onCategorize}
          >
            <button
              type="button"
              className={cn(
                "-ml-1.5 max-w-full truncate cursor-pointer rounded-lg px-1.5 py-0.5 text-left text-body outline-none hover:bg-row-highlight data-popup-open:control-pressed focus-visible:ring-2 focus-visible:ring-focus-ring",
                category ? "text-foreground" : "text-faint-foreground",
              )}
            >
              {category ?? "Categorize"}
            </button>
          </CategoryPicker>
        ) : (
          <span
            className={cn(
              "block truncate text-body",
              entry.pairedWith ? "text-muted-foreground" : "text-foreground",
            )}
          >
            {category}
          </span>
        )}
      </span>
      <span className={cn(ACCOUNT, "truncate text-body text-muted-foreground")}>{accountName}</span>
      <Money
        minor={entry.amountMinor}
        currency={entry.currency}
        className="text-right font-medium"
      />
    </div>
  );
}

export function PendingRow({ line, account }: { line: PendingLine; account?: Account }) {
  return (
    <div
      className={cn(COLUMNS, "border-b border-border/40 px-4 text-sm text-muted-foreground")}
      style={{ height: ROW_HEIGHT }}
    >
      <span />
      <span className="tabular-nums">{line.bookedOn ? shortDay(line.bookedOn) : ""}</span>
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="truncate font-medium">{line.description}</span>
        <span className="truncate text-xs">Pending at the bank</span>
      </span>
      <span />
      <span className={cn(ACCOUNT, "truncate text-body")}>{account?.name}</span>
      <span className="text-right font-medium tabular-nums">
        {formatMoney(line.amountMinor, line.currency)}
      </span>
    </div>
  );
}

export function WaitingRow({
  waiting,
  account,
  named,
}: {
  waiting: Waiting;
  account?: Account;
  /** Whether the list names each row's account: not when it shows one account. */
  named: boolean;
}) {
  const { input, error } = waiting;
  const refresh = useRefresh();
  const perform = useAccountingAction();
  return (
    <div
      className={cn(COLUMNS, "border-b border-border/40 px-4 text-sm")}
      style={{ height: ROW_HEIGHT }}
    >
      <span />
      <span className="text-muted-foreground tabular-nums">{shortDay(input.bookedOn)}</span>
      <span className="flex min-w-0 flex-col leading-tight">
        <span className="truncate font-medium text-foreground">{input.description}</span>
        <span
          className={cn(
            "truncate text-xs",
            error ? "text-destructive-foreground" : "text-muted-foreground",
          )}
        >
          {error ?? "Waiting to be sent"}
        </span>
      </span>
      <span>
        {error ? (
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() =>
              void perform(
                () => accountingApi.discardWaiting(input.key),
                () => refresh(),
              )
            }
          >
            Discard
          </Button>
        ) : null}
      </span>
      <span className={cn(ACCOUNT, "truncate text-body text-muted-foreground")}>
        {named ? account?.name : null}
      </span>
      <span className="text-right font-medium text-muted-foreground tabular-nums">
        {account ? formatMoney(input.amountMinor, account.currency) : null}
      </span>
    </div>
  );
}
