import { Button, IconButton } from "@otter/ui/components/button";
import { DraftInput } from "@otter/ui/components/input";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { ChevronDownIcon, SplitIcon, WandSparklesIcon, XIcon } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";
import { useState } from "react";
import {
  accountingApi,
  type Account,
  type Category,
  type EntryDetail,
  type LayerPatch,
  type Workspace,
} from "../../shared/api";
import { categoryLabel, longDay } from "../../shared/filters";
import { errorText, useEntry, useRules, useTabs } from "../../shared/hooks";
import { useChange } from "../actions";
import { openDialog } from "../dialog-state";
import { CategoryPicker } from "../category-picker";
import { Money } from "../money";
import { EntryFacts } from "./entry-facts";
import { Labeled, Note } from "./fields";
import { ProofSection } from "./proofs";
import { SplitEditor } from "./split-editor";
import { PairedWith, TransferMenu } from "./transfers";

const NOBODY = "__nobody__";
const NEW_TAB = "__new__";

/** An entry beside the ledger: what the bank said, which stays, and what's decided about it. */
export function EntryPanel({
  workspace,
  id,
  accounts,
  categories,
  onClose,
  onOpen,
}: {
  workspace: Workspace;
  id: string;
  accounts: Account[];
  categories: Category[];
  onClose: () => void;
  onOpen: (id: string) => void;
}) {
  const entry = useEntry(workspace.id, id);
  return (
    <aside
      aria-label="Entry"
      className="flex w-[23.5rem] shrink-0 flex-col border-l border-border/60"
    >
      <div className="flex h-[calc(--spacing(7)+--spacing(2.5))] shrink-0 items-start justify-between px-4">
        <span className="flex h-7 items-center text-sm font-medium text-foreground">Entry</span>
        <HintTooltip label="Close">
          <IconButton label="Close" className="rounded-pill" onClick={onClose}>
            <XIcon />
          </IconButton>
        </HintTooltip>
      </div>
      {entry.data ? (
        <Detail
          key={entry.data.id}
          workspace={workspace}
          entry={entry.data}
          accounts={accounts}
          categories={categories}
          onGone={onClose}
          onOpen={onOpen}
        />
      ) : (
        <p className="px-4 py-6 text-sm text-muted-foreground">
          {entry.error ? errorText(entry.error) : "Loading…"}
        </p>
      )}
    </aside>
  );
}

function Detail({
  workspace,
  entry,
  accounts,
  categories,
  onGone,
  onOpen,
}: {
  workspace: Workspace;
  entry: EntryDetail;
  accounts: Account[];
  categories: Category[];
  onGone: () => void;
  onOpen: (id: string) => void;
}) {
  const change = useChange(workspace.id);
  const writable = workspace.role !== "viewer";
  const [splitting, setSplitting] = useState(false);
  const set = (patch: LayerPatch, done: string) =>
    void change(() => accountingApi.annotate(workspace.id, [entry.id], patch), done);
  const account = accounts.find((a) => a.id === entry.accountId);
  const tabs = useTabs(workspace.id).data ?? [];
  const listed = tabs.filter((t) => !t.archived || t.id === entry.tabId);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 pb-6">
      <div className="flex flex-col gap-1">
        <Money
          minor={entry.amountMinor}
          currency={entry.currency}
          className="text-2xl font-medium tracking-[-0.01em] text-foreground"
        />
        <span className="text-sm text-muted-foreground">
          {longDay(entry.bookedOn)}
          {account ? ` · ${account.name}` : ""}
        </span>
      </div>

      <div className="flex flex-col gap-3">
        <Labeled label="Merchant">
          <DraftInput
            size="sm"
            value={entry.merchant ?? ""}
            placeholder={entry.counterparty ?? "A name for it"}
            disabled={!writable}
            onCommit={(merchant) => set({ merchant: merchant || null }, "Merchant saved")}
          />
        </Labeled>
        {entry.pairedWith ? (
          <Labeled label="Transfer">
            <PairedWith
              workspace={workspace}
              entry={entry}
              other={entry.pairedWith}
              accounts={accounts}
              onOpen={onOpen}
            />
          </Labeled>
        ) : null}
        {entry.pairedWith && !entry.categoryId && !entry.splits.length ? null : (
          <Labeled label="Category">
            {entry.splits.length || splitting ? (
              <SplitEditor
                entry={entry}
                categories={categories}
                workspace={workspace}
                onCancel={() => setSplitting(false)}
              />
            ) : (
              <div className="flex items-center gap-1.5">
                <CategoryPicker
                  categories={categories}
                  value={entry.categoryId}
                  none="No category"
                  onPick={(categoryId) =>
                    set(
                      { categoryId },
                      categoryId
                        ? `Categorized as ${categoryLabel(categories, categoryId)}`
                        : "Category cleared",
                    )
                  }
                >
                  <Button size="sm" disabled={!writable} className="min-w-0 flex-1 justify-between">
                    <span className="truncate">
                      {categoryLabel(categories, entry.categoryId) ?? "Choose a category"}
                    </span>
                    <ChevronDownIcon />
                  </Button>
                </CategoryPicker>
                {writable ? (
                  <HintTooltip label="Split across categories">
                    <IconButton label="Split across categories" onClick={() => setSplitting(true)}>
                      <SplitIcon />
                    </IconButton>
                  </HintTooltip>
                ) : null}
              </div>
            )}
          </Labeled>
        )}
        {tabs.length || writable ? (
          <Labeled label="Owed">
            <Select
              value={entry.tabId ?? NOBODY}
              items={[
                { value: NOBODY, label: "Nobody" },
                ...listed.map((t) => ({ value: t.id, label: t.name })),
                { value: NEW_TAB, label: "Someone new…" },
              ]}
              disabled={!writable}
              onValueChange={(value) => {
                if (value === NEW_TAB) openDialog({ type: "tab", workspace, entry });
                else if (value === NOBODY) set({ tabId: null }, "Taken off the tab");
                else if (value)
                  set({ tabId: value }, `On ${tabs.find((t) => t.id === value)?.name ?? ""}`);
              }}
            >
              <SelectTrigger aria-label="Owed" className="h-7 w-full text-body">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NOBODY}>Nobody</SelectItem>
                {listed.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.name}
                  </SelectItem>
                ))}
                {writable ? <SelectItem value={NEW_TAB}>Someone new…</SelectItem> : null}
              </SelectContent>
            </Select>
          </Labeled>
        ) : null}
        <RuleLine workspace={workspace} entry={entry} writable={writable} />
        {writable && !entry.pairedWith ? (
          <TransferMenu workspace={workspace} entry={entry} accounts={accounts} />
        ) : null}
        <Labeled label="Note">
          <Note
            value={entry.note}
            disabled={!writable}
            onCommit={(note) =>
              change(() => accountingApi.annotate(workspace.id, [entry.id], { note }), "Note saved")
            }
          />
        </Labeled>
        <Labeled label="Tags">
          <DraftInput
            size="sm"
            value={entry.tags.join(", ")}
            placeholder="flat, trip to Lisbon"
            disabled={!writable}
            onCommit={(text) =>
              set(
                {
                  tags: text
                    .split(",")
                    .map((t) => t.trim())
                    .filter(Boolean),
                },
                "Tags saved",
              )
            }
          />
        </Labeled>
      </div>

      <ProofSection workspace={workspace} entry={entry} writable={writable} />
      <EntryFacts workspace={workspace} entry={entry} categories={categories} onGone={onGone} />
    </div>
  );
}

/** Which rule decided the entry; or, decided by hand, the way to make it one. */
function RuleLine({
  workspace,
  entry,
  writable,
}: {
  workspace: Workspace;
  entry: EntryDetail;
  writable: boolean;
}) {
  const rules = useRules(workspace.id).data ?? [];
  const words = `${entry.description} ${entry.counterparty ?? ""}`.toLowerCase();
  // The rule that decided it; or, decided by hand, one that would have.
  const rule =
    rules.find((r) => r.id === entry.ruleId) ??
    rules.find((r) => words.includes(r.match.text.toLowerCase()));
  if (rule)
    return (
      <Button
        size="xs"
        variant="ghost-muted"
        className="h-auto max-w-full self-start py-1 text-left whitespace-normal"
        onClick={() => openDialog({ type: "rules", workspace })}
      >
        {rule.id === entry.ruleId ? "Decided by" : "Covered by"} your rule for “{rule.match.text}”
      </Button>
    );
  if (!writable || !entry.categoryId || entry.splits.length) return null;
  return (
    <Button
      size="xs"
      variant="ghost-muted"
      className="self-start"
      onClick={() => openDialog({ type: "rule", workspace, entry })}
    >
      <WandSparklesIcon />
      Always categorize like this…
    </Button>
  );
}
