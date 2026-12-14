import { Button } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import { Field } from "@otter/ui/components/field";
import { Input } from "@otter/ui/components/input";
import { Switch } from "@otter/ui/components/switch";
import { useQuery } from "@tanstack/react-query";
import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";
import { accountingApi, type Entry, type Workspace } from "../../shared/api";
import { categoryLabel, shortDay } from "../../shared/filters";
import { errorText, useCategories, useRules } from "../../shared/hooks";
import { formatMoney } from "../../shared/money";
import { useChange, useDialogActions, useDialogVisit } from "../actions";
import { CategoryPicker } from "../category-picker";

/** The words a rule would look for, from an entry: the bank's, without what changes each time. */
const ruleText = (entry: Entry) =>
  (entry.counterparty ?? entry.description)
    .replace(/\b\d[\d./-]*\b/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** A rule from an entry decided by hand: tried against the ledger before it is made. */
export function RuleDialog({ workspace, entry }: { workspace: Workspace; entry: Entry }) {
  const categories = useCategories(workspace.id).data ?? [];
  const { close, pending, save } = useDialogActions(workspace.id);
  const [text, setText] = useState(() => ruleText(entry));
  const [categoryId, setCategoryId] = useState(entry.categoryId);
  const [merchant, setMerchant] = useState(entry.merchant ?? "");
  const [past, setPast] = useState(true);
  const asked = text.trim();
  const preview = useQuery({
    queryKey: ["otter-accounting", "rule-preview", workspace.id, asked],
    queryFn: () => accountingApi.previewRule(workspace.id, { text: asked }),
    enabled: asked.length >= 2,
    retry: false,
  });
  const found = asked.length >= 2 ? preview.data : undefined;
  return (
    <Dialog
      open
      size="large"
      title="Always categorize like this"
      description="A rule decides the entries it matches as they arrive. What you decide by hand always wins."
      onOpenChange={(open) => !open && close()}
      confirmLabel="Create rule"
      confirmDisabled={!found || asked.length < 2 || (!categoryId && !merchant.trim()) || pending}
      onConfirm={() =>
        save(
          () =>
            accountingApi.createRule(workspace.id, {
              match: { text: asked },
              set: { categoryId, merchant: merchant.trim() || null },
              applyToPast: past,
            }),
          ({ data }) =>
            data.applied
              ? `Rule created, and applied to ${data.applied === 1 ? "an entry" : `${data.applied} entries`}`
              : "Rule created",
        )
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="When the bank's description or counterparty contains">
          <Input autoFocus value={text} maxLength={200} onChange={(e) => setText(e.target.value)} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Category">
            <CategoryPicker
              categories={categories}
              value={categoryId}
              none="No category"
              onPick={setCategoryId}
            >
              <Button className="justify-between">
                <span className="truncate">
                  {categoryLabel(categories, categoryId) ?? "Leave as it is"}
                </span>
                <ChevronDownIcon />
              </Button>
            </CategoryPicker>
          </Field>
          <Field label="Merchant">
            <Input
              value={merchant}
              maxLength={200}
              placeholder="Leave as it is"
              onChange={(e) => setMerchant(e.target.value)}
            />
          </Field>
        </div>
        {found ? (
          <div className="flex flex-col gap-2">
            <span className="text-body text-muted-foreground">
              {found.matches === 0
                ? "Nothing in the ledger matches yet."
                : `Matches ${found.matches === 1 ? "an entry" : `${found.matches.toLocaleString()} entries`} in the ledger, ${found.uncategorized.toLocaleString()} without a category.`}
            </span>
            {found.sample.length ? (
              <div className="max-h-44 overflow-y-auto rounded-xl border border-border/60">
                {found.sample.map((e) => (
                  <div
                    key={e.id}
                    className="grid h-8 grid-cols-[5rem_minmax(0,1fr)_7rem] items-center gap-3 border-b border-border/40 px-3 text-body last:border-b-0"
                  >
                    <span className="text-muted-foreground tabular-nums">
                      {shortDay(e.bookedOn)}
                    </span>
                    <span className="truncate">{e.counterparty ?? e.description}</span>
                    <span className="text-right tabular-nums">
                      {formatMoney(e.amountMinor, e.currency, true)}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
            {found.uncategorized ? (
              <label className="flex items-center gap-2 text-body text-foreground">
                <Switch checked={past} onCheckedChange={(on: boolean) => setPast(Boolean(on))} />
                Also decide the {found.uncategorized === 1 ? "one" : found.uncategorized} without a
                category now
              </label>
            ) : null}
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}

export function RulesDialog({ workspace }: { workspace: Workspace }) {
  const { close } = useDialogVisit();
  const rules = useRules(workspace.id);
  const categories = useCategories(workspace.id).data ?? [];
  const change = useChange(workspace.id);
  const writable = workspace.role !== "viewer";
  return (
    <Dialog
      open
      size="large"
      title="Rules"
      description="Each decides the entries it matches as they arrive, the oldest first. Make one from an entry you categorized: Always categorize like this."
      onOpenChange={(open) => !open && close()}
    >
      <div className="flex max-h-[26rem] flex-col overflow-y-auto">
        {rules.data?.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No rules yet.</p>
        ) : null}
        {rules.error ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{errorText(rules.error)}</p>
        ) : null}
        {(rules.data ?? []).map((rule) => (
          <div
            key={rule.id}
            className="flex min-h-11 items-center gap-3 border-b border-border/40 py-1.5 last:border-b-0"
          >
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-sm text-foreground">“{rule.match.text}”</span>
              <span className="truncate text-xs text-muted-foreground">
                {[
                  categoryLabel(categories, rule.set.categoryId),
                  rule.set.merchant ? `shown as ${rule.set.merchant}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </div>
            {writable ? (
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() =>
                  void change(
                    () => accountingApi.removeRule(workspace.id, rule.id),
                    `Removed the rule for “${rule.match.text}”`,
                  )
                }
              >
                Remove
              </Button>
            ) : null}
          </div>
        ))}
      </div>
    </Dialog>
  );
}
