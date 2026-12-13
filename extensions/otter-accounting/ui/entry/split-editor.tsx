import { Button, IconButton } from "@otter/ui/components/button";
import { Input } from "@otter/ui/components/input";
import { cn } from "@otter/ui/lib/utils";
import { ChevronDownIcon, PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";
import type { Category, LayerPatch } from "../../shared/api";
import { categoryLabel } from "../../shared/filters";
import { editableMoney, formatMoney } from "../../shared/money";
import { CategoryPicker } from "../category-picker";
import { accountingApi, type EntryDetail, type Workspace } from "../../shared/api";
import { useChange } from "../actions";
import { MAX_PARTS, splitAmounts, splitFields, type Part } from "./splits";

export function SplitEditor({
  workspace,
  entry,
  categories,
  onCancel,
}: {
  workspace: Workspace;
  entry: EntryDetail;
  categories: Category[];
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<Part[] | null>(null);
  const [pending, setPending] = useState(false);
  const change = useChange(workspace.id);
  const writable = workspace.role !== "viewer";
  const parts = draft ?? splitFields(entry);
  const setParts = (edit: (parts: Part[]) => Part[]) => setDraft((now) => edit(now ?? parts));
  const { left, splits } = splitAmounts(entry, parts);
  const save = async (parts: NonNullable<LayerPatch["splits"]>) => {
    if (pending || !writable) return;
    setPending(true);
    const saved = await change(
      () => accountingApi.annotate(workspace.id, [entry.id], { splits: parts }),
      parts.length ? "Split saved" : "Split removed",
    );
    setPending(false);
    if (saved) {
      setDraft(null);
      onCancel();
    }
  };
  const update = (index: number, patch: Partial<Part>) =>
    setParts((now) => now.map((p, i) => (i === index ? { ...p, ...patch } : p)));
  const saved = entry.splits.length > 0;

  return (
    <div className="flex flex-col gap-1.5">
      {parts.map((part, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- parts have no identity but their place.
        <div key={index} className="flex items-center gap-1.5">
          <CategoryPicker
            categories={categories}
            value={part.categoryId}
            none="No category"
            onPick={(categoryId) => update(index, { categoryId })}
          >
            <Button
              size="sm"
              disabled={!writable || pending}
              className="min-w-0 flex-1 justify-between"
            >
              <span className="truncate">
                {categoryLabel(categories, part.categoryId) ?? "Category"}
              </span>
              <ChevronDownIcon />
            </Button>
          </CategoryPicker>
          <Input
            size="sm"
            inputMode="decimal"
            aria-label="Amount"
            value={part.amount}
            disabled={!writable || pending}
            className="w-24 text-right tabular-nums"
            onChange={(e) => update(index, { amount: e.target.value })}
          />
          {writable ? (
            <IconButton
              label="Remove part"
              disabled={parts.length <= 2 || pending}
              onClick={() => setParts((now) => now.filter((_, i) => i !== index))}
            >
              <XIcon />
            </IconButton>
          ) : null}
        </div>
      ))}
      {writable ? (
        <>
          <div className="flex items-center justify-between">
            <Button
              size="xs"
              variant="ghost-muted"
              disabled={pending || parts.length >= MAX_PARTS}
              onClick={() =>
                setParts((now) => [
                  ...now,
                  {
                    categoryId: null,
                    amount: left > 0 ? editableMoney(left, entry.currency) : "",
                    note: "",
                  },
                ])
              }
            >
              <PlusIcon />
              Add a part
            </Button>
            <span
              className={cn(
                "text-xs tabular-nums",
                left === 0 ? "text-muted-foreground" : "text-destructive-foreground",
              )}
            >
              {left === 0
                ? "Adds up"
                : `${formatMoney(Math.abs(left), entry.currency)} ${left > 0 ? "left" : "too much"}`}
            </span>
          </div>
          <div className="flex gap-1.5">
            <Button
              size="sm"
              variant="primary"
              disabled={!splits || pending}
              onClick={() => splits && void save(splits)}
            >
              Save split
            </Button>
            <Button
              size="sm"
              variant="ghost-muted"
              disabled={pending}
              onClick={saved ? () => void save([]) : onCancel}
            >
              {saved ? "Remove split" : "Cancel"}
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}
