import { Button } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import { Field } from "@otter/ui/components/field";
import { Input } from "@otter/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";
import { ToggleGroup, ToggleGroupItem } from "@otter/ui/components/toggle-group";
import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";
import { accountingApi, type Entry, type Workspace } from "../../shared/api";
import { categoryLabel, today } from "../../shared/filters";
import { useCategories, useOverview } from "../../shared/hooks";
import { editableMoney } from "../../shared/money";
import { useDialogActions } from "../actions";
import { CategoryPicker } from "../category-picker";
import { entryAccount, entryFacts } from "./entry-fields";

export function EntryDialog({
  workspace,
  accountId,
  entry,
}: {
  workspace: Workspace;
  accountId?: string;
  entry?: Entry;
}) {
  const accounts = (useOverview(workspace.id).data?.accounts ?? []).filter((a) => !a.archived);
  const categories = useCategories(workspace.id).data ?? [];
  const { pending, close, save } = useDialogActions(workspace.id);
  const [account, setAccount] = useState<string | null>(entry?.accountId ?? accountId ?? null);
  const chosen = entryAccount(accounts, account);
  const [out, setOut] = useState(entry ? entry.amountMinor <= 0 : true);
  const [amount, setAmount] = useState(
    entry ? editableMoney(entry.amountMinor, entry.currency) : "",
  );
  const [description, setDescription] = useState(entry?.description ?? "");
  const [day, setDay] = useState(entry?.bookedOn ?? today());
  const [categoryId, setCategoryId] = useState<string | null>(entry?.categoryId ?? null);
  // Kept for the dialog's life: sending it again, after a failure, adds one entry.
  const [key] = useState(() => crypto.randomUUID());
  const facts = chosen && entryFacts(chosen, { day, amount, out, description });
  const submit = () => {
    if (!facts) return;
    return entry
      ? save(() => accountingApi.amendEntry(workspace.id, entry.id, facts), "Entry saved")
      : save(
          () => accountingApi.addEntry(workspace.id, { ...facts, categoryId, key }),
          (added) =>
            added.waiting ? "Kept here. It's sent when Accounting can be reached." : "Entry added",
        );
  };
  return (
    <Dialog
      open
      title={entry ? "Edit entry" : "Add entry"}
      onOpenChange={(open) => !open && close()}
      confirmLabel={pending ? "Saving…" : entry ? "Save" : "Add"}
      confirmDisabled={!facts || pending}
      onConfirm={submit}
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-end gap-2">
          <ToggleGroup
            variant="segmented"
            value={[out ? "out" : "in"]}
            onValueChange={(value: string[]) => value[0] && setOut(value[0] === "out")}
          >
            <ToggleGroupItem value="out">Money out</ToggleGroupItem>
            <ToggleGroupItem value="in">Money in</ToggleGroupItem>
          </ToggleGroup>
          <Field label="Amount" className="flex-1">
            <Input
              autoFocus
              inputMode="decimal"
              placeholder="0.00"
              value={amount}
              className="text-right tabular-nums"
              onChange={(e) => setAmount(e.target.value)}
            />
          </Field>
        </div>
        <Field label="What for">
          <Input
            value={description}
            maxLength={500}
            placeholder="Bakery"
            onChange={(e) => setDescription(e.target.value)}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Account">
            <Select
              value={chosen?.id ?? null}
              items={accounts.map((a) => ({ value: a.id, label: a.name }))}
              onValueChange={setAccount}
            >
              <SelectTrigger aria-label="Account">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {accounts.map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {a.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Date">
            <Input
              type="date"
              value={day}
              max="9999-12-31"
              onChange={(e) => setDay(e.target.value)}
            />
          </Field>
        </div>
        {entry ? null : (
          <Field label="Category">
            <CategoryPicker
              categories={categories}
              value={categoryId}
              none="No category"
              onPick={setCategoryId}
            >
              <Button className="justify-between">
                <span className="truncate">
                  {categoryLabel(categories, categoryId) ?? "Choose later"}
                </span>
                <ChevronDownIcon />
              </Button>
            </CategoryPicker>
          </Field>
        )}
        {accounts.length === 0 ? (
          <p className="text-body text-muted-foreground">Add an account first.</p>
        ) : null}
      </div>
    </Dialog>
  );
}
