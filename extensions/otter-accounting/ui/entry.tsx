import { Button, IconButton } from "@otter/ui/components/button";
import { DraftInput, Input } from "@otter/ui/components/input";
import { Textarea } from "@otter/ui/components/textarea";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import {
  ArrowLeftRightIcon,
  ChevronDownIcon,
  PaperclipIcon,
  PlusIcon,
  SplitIcon,
  WalletIcon,
  WandSparklesIcon,
  XIcon,
} from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";
import { toast } from "@otter/ui/components/toast";
import { useRef, useState, type ReactNode } from "react";

import {
  accountingApi,
  type Account,
  type Category,
  type EntryDetail,
  type LayerPatch,
  type Workspace,
} from "../shared/api";
import { categoryLabel, longDay, shortDay } from "../shared/filters";
import { errorText, useEntry, useProofs, useRules, useTabs, useTransfers } from "../shared/hooks";
import { editableMoney, formatMoney, parseMoney } from "../shared/money";
import { openDialog, useChange } from "./actions";
import { CategoryPicker } from "./category-picker";
import { Money } from "./money";

const LABEL = "text-xs text-muted-foreground";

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
          <IconButton label="Close" onClick={onClose}>
            <XIcon />
          </IconButton>
        </HintTooltip>
      </div>
      {entry.data ? (
        <Detail
          key={entry.dataUpdatedAt}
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
  const manual = entry.source === "manual";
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
              <Splits
                entry={entry}
                categories={categories}
                writable={writable}
                onSave={(splits) => {
                  setSplitting(false);
                  set({ splits }, splits.length ? "Split saved" : "Split removed");
                }}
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
            onCommit={(note) => set({ note }, "Note saved")}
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

      <Section title={manual ? "Entered by hand" : "From the bank"}>
        <Fact label="Description">{entry.description}</Fact>
        <Fact label="Counterparty">{entry.counterparty}</Fact>
        <Fact label="Their account">{entry.counterpartyAccount}</Fact>
        <Fact label="Reference">{entry.reference}</Fact>
        <Fact label="Value date">
          {entry.valueOn && entry.valueOn !== entry.bookedOn ? longDay(entry.valueOn) : null}
        </Fact>
        <Fact label="Statement">{entry.importName}</Fact>
        {manual && writable ? (
          <div className="flex gap-1.5 pt-1">
            <Button size="sm" onClick={() => openDialog({ type: "entry", workspace, entry })}>
              Edit
            </Button>
            <Button
              size="sm"
              variant="ghost-destructive"
              onClick={() =>
                void change(
                  () => accountingApi.removeEntry(workspace.id, entry.id),
                  "Entry deleted",
                ).then((done) => done && onGone())
              }
            >
              Delete
            </Button>
          </div>
        ) : null}
      </Section>

      {entry.raw ? (
        <Section title="The statement's row">
          {Object.entries(entry.raw)
            .filter(([, value]) => value !== "")
            .map(([key, value]) => (
              <Fact key={key} label={key}>
                {value}
              </Fact>
            ))}
        </Section>
      ) : null}

      {entry.history.length ? (
        <Section title="History">
          {entry.history.map((step) => (
            <div key={step.seq} className="flex flex-col text-body">
              <span className="text-foreground">{describe(step, categories)}</span>
              <span className={LABEL}>
                {step.actor.name} ·{" "}
                {new Date(step.at).toLocaleString(undefined, {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </span>
            </div>
          ))}
        </Section>
      ) : null}
    </div>
  );
}

const size = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () =>
      resolve(String(reader.result).replace(/^data:[^,]*,/, "")),
    );
    reader.addEventListener("error", () => reject(new Error(`Couldn't read ${file.name}.`)));
    reader.readAsDataURL(file);
  });
}

/** An entry's proof: its files, the way to add one, and what's said when there is none. */
function ProofSection({
  workspace,
  entry,
  writable,
}: {
  workspace: Workspace;
  entry: EntryDetail;
  writable: boolean;
}) {
  const change = useChange(workspace.id);
  const input = useRef<HTMLInputElement>(null);
  const all = useProofs(workspace.id).data ?? [];
  const mine = entry.proofIds.flatMap((id) => all.filter((p) => p.id === id));
  const waiting = all.filter((p) => p.entries === 0);
  const set = (patch: LayerPatch, done: string) =>
    void change(() => accountingApi.annotate(workspace.id, [entry.id], patch), done);
  const add = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 25 * 1024 * 1024) return void toast.error(`${file.name} is over 25 MB.`);
    await change(
      async () =>
        accountingApi.addProof(
          workspace.id,
          { name: file.name, type: file.type, base64: await readBase64(file) },
          entry.id,
        ),
      `Attached ${file.name}`,
    );
  };
  return (
    <Section title="Proof">
      {mine.map((proof) => (
        <div key={proof.id} className="flex items-center gap-1.5">
          <Button
            size="sm"
            className="min-w-0 flex-1 justify-start"
            onClick={() =>
              void accountingApi
                .openProof(workspace.id, proof.id, proof.name)
                .catch((error) => toast.error(errorText(error)))
            }
          >
            <PaperclipIcon />
            <span className="truncate">{proof.name}</span>
            <span className="ml-auto shrink-0 text-xs text-muted-foreground">
              {size(proof.size)}
            </span>
          </Button>
          {writable ? (
            <HintTooltip label="Detach">
              <IconButton
                label="Detach"
                onClick={() =>
                  set(
                    { proofIds: entry.proofIds.filter((id) => id !== proof.id) },
                    `Detached ${proof.name}`,
                  )
                }
              >
                <XIcon />
              </IconButton>
            </HintTooltip>
          ) : null}
        </div>
      ))}
      {mine.length === 0 && entry.proofMark ? (
        <span className="text-body text-muted-foreground">
          {entry.proofMark === "missing" ? "Its proof is still missing." : "It needs no proof."}
        </span>
      ) : null}
      {writable ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            ref={input}
            type="file"
            className="hidden"
            onChange={(e) => {
              void add(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <Button size="xs" onClick={() => input.current?.click()}>
            <PlusIcon />
            Add a file
          </Button>
          {waiting.length ? (
            <DropdownMenu>
              <DropdownMenuTrigger render={<Button size="xs" variant="ghost-muted" />}>
                Waiting receipts
                <ChevronDownIcon />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="min-w-64">
                {waiting.slice(0, 20).map((proof) => (
                  <DropdownMenuItem
                    key={proof.id}
                    icon={<PaperclipIcon />}
                    onClick={() =>
                      set({ proofIds: [...entry.proofIds, proof.id] }, `Attached ${proof.name}`)
                    }
                  >
                    {proof.name}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          {mine.length === 0 ? (
            <>
              <Button
                size="xs"
                variant="ghost-muted"
                aria-pressed={entry.proofMark === "missing"}
                onClick={() =>
                  set(
                    { proofMark: entry.proofMark === "missing" ? null : "missing" },
                    entry.proofMark === "missing"
                      ? "No longer marked missing"
                      : "Marked as missing proof",
                  )
                }
              >
                {entry.proofMark === "missing" ? "Not missing" : "Still missing"}
              </Button>
              <Button
                size="xs"
                variant="ghost-muted"
                aria-pressed={entry.proofMark === "not_required"}
                onClick={() =>
                  set(
                    { proofMark: entry.proofMark === "not_required" ? null : "not_required" },
                    entry.proofMark === "not_required"
                      ? "Proof may be needed again"
                      : "Marked as needing no proof",
                  )
                }
              >
                {entry.proofMark === "not_required" ? "May need proof" : "None needed"}
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
    </Section>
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
      <button
        type="button"
        className="self-start text-left text-xs text-muted-foreground hover:text-foreground"
        onClick={() => openDialog({ type: "rules", workspace })}
      >
        {rule.id === entry.ruleId ? "Decided by" : "Covered by"} your rule for “{rule.match.text}”
      </button>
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

/** The other side of a transfer: where the money went, or came from. */
function PairedWith({
  workspace,
  entry,
  other,
  accounts,
  onOpen,
}: {
  workspace: Workspace;
  entry: EntryDetail;
  other: string;
  accounts: Account[];
  onOpen: (id: string) => void;
}) {
  const side = useEntry(workspace.id, other).data;
  const change = useChange(workspace.id);
  const account = accounts.find((a) => a.id === side?.accountId);
  return (
    <div className="flex items-center gap-1.5">
      <Button size="sm" className="min-w-0 flex-1 justify-start" onClick={() => onOpen(other)}>
        <ArrowLeftRightIcon />
        <span className="truncate">
          {entry.amountMinor < 0 ? "To" : "From"} {account?.name ?? "another account"}
          {side ? `, ${shortDay(side.bookedOn)}` : ""}
        </span>
      </Button>
      {workspace.role === "viewer" ? null : (
        <Button
          size="sm"
          variant="ghost-muted"
          onClick={() =>
            void change(
              () => accountingApi.unpairTransfer(workspace.id, entry.id),
              "Transfer unpaired",
            )
          }
        >
          Unpair
        </Button>
      )}
    </div>
  );
}

/**
 * Says an entry only moved money: pairs it with the entry that looks like its other side, or
 * adds that side by hand to a cash account, which has no statement to bring it.
 */
function TransferMenu({
  workspace,
  entry,
  accounts,
}: {
  workspace: Workspace;
  entry: EntryDetail;
  accounts: Account[];
}) {
  const change = useChange(workspace.id);
  const match = (useTransfers(workspace.id, true).data ?? []).find(
    (t) => t.out.id === entry.id || t.in.id === entry.id,
  );
  const other = match ? (match.out.id === entry.id ? match.in : match.out) : null;
  const out = entry.amountMinor < 0;
  const wallets = accounts.filter(
    (a) =>
      a.kind === "cash" && !a.archived && a.id !== entry.accountId && a.currency === entry.currency,
  );
  if (!other && !wallets.length) return null;
  const name = (id: string) => accounts.find((a) => a.id === id)?.name ?? "another account";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button size="xs" variant="ghost-muted" className="self-start" />}
      >
        <ArrowLeftRightIcon />
        It's a transfer…
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-64">
        {other ? (
          <DropdownMenuItem
            icon={<ArrowLeftRightIcon />}
            onClick={() =>
              void change(
                () =>
                  accountingApi.pairTransfers(workspace.id, [
                    out ? [entry.id, other.id] : [other.id, entry.id],
                  ]),
                "Transfer paired",
              )
            }
          >
            {out ? "To" : "From"} {name(other.accountId)}, {shortDay(other.bookedOn)}
          </DropdownMenuItem>
        ) : null}
        {other && wallets.length ? <DropdownMenuSeparator /> : null}
        {wallets.length ? (
          <DropdownMenuLabel>{out ? "Cash, put in" : "Cash, taken from"}</DropdownMenuLabel>
        ) : null}
        {wallets.map((wallet) => (
          <DropdownMenuItem
            key={wallet.id}
            icon={<WalletIcon />}
            onClick={() =>
              void change(
                () => accountingApi.addCounterpart(workspace.id, entry.id, wallet.id),
                `Recorded in ${wallet.name}`,
              )
            }
          >
            {wallet.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const NOBODY = "__nobody__";
const NEW_TAB = "__new__";

/** One step of an entry's history, in words. */
function describe(step: EntryDetail["history"][number], categories: Category[]): string {
  const undo = step.undoes ? " (undo)" : "";
  if (step.kind === "line")
    return `${step.before === null ? "Added" : step.after === null ? "Deleted" : "Edited"}${undo}`;
  const after = (step.after ?? {}) as LayerPatch & { pairedWith?: string | null };
  const parts: string[] = [];
  if ("pairedWith" in after) parts.push(after.pairedWith ? "paired as a transfer" : "unpaired");
  if ("proofIds" in after) parts.push(after.proofIds?.length ? "proof attached" : "proof detached");
  else if ("proofMark" in after)
    parts.push(
      after.proofMark === "missing"
        ? "proof marked missing"
        : after.proofMark === "not_required"
          ? "marked as needing no proof"
          : "proof mark cleared",
    );
  if (after.splits?.length) parts.push(`split in ${after.splits.length}`);
  else if ("categoryId" in after)
    parts.push(
      after.categoryId
        ? `category: ${categoryLabel(categories, after.categoryId) ?? "one since removed"}`
        : "category cleared",
    );
  if ("tabId" in after) parts.push(after.tabId ? "marked as owed" : "no longer owed");
  if ("merchant" in after)
    parts.push(after.merchant ? `merchant: ${after.merchant}` : "merchant cleared");
  if ("note" in after) parts.push(after.note ? "note changed" : "note cleared");
  if ("tags" in after)
    parts.push(after.tags?.length ? `tags: ${after.tags.join(", ")}` : "tags cleared");
  const text = parts.join(", ") || "edited";
  return `${text[0]!.toUpperCase()}${text.slice(1)}${undo}`;
}

function Labeled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className={LABEL}>{label}</span>
      {children}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2 border-t border-border/60 pt-4">
      <h2 className="text-xs font-medium text-muted-foreground">{title}</h2>
      {children}
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  if (children === null || children === undefined || children === "") return null;
  return (
    <div className="flex gap-3 text-body">
      <span className="w-28 shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 break-words text-foreground select-text">{children}</span>
    </div>
  );
}

function Note({
  value,
  disabled,
  onCommit,
}: {
  value: string;
  disabled: boolean;
  onCommit: (note: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  return (
    <Textarea
      value={draft}
      disabled={disabled}
      placeholder="What it was for"
      className="min-h-9 text-sm"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => draft.trim() !== value && onCommit(draft.trim())}
    />
  );
}

type Part = { categoryId: string | null; amount: string; note: string };

/** The parts of a split: each a category and its share, adding up to the entry's amount. */
function Splits({
  entry,
  categories,
  writable,
  onSave,
  onCancel,
}: {
  entry: EntryDetail;
  categories: Category[];
  writable: boolean;
  onSave: (splits: NonNullable<LayerPatch["splits"]>) => void;
  onCancel: () => void;
}) {
  const sign = entry.amountMinor < 0 ? -1 : 1;
  const [parts, setParts] = useState<Part[]>(() =>
    entry.splits.length
      ? entry.splits.map((s) => ({
          categoryId: s.categoryId,
          amount: editableMoney(s.amountMinor, entry.currency),
          note: s.note,
        }))
      : [
          {
            categoryId: entry.categoryId,
            amount: editableMoney(entry.amountMinor, entry.currency),
            note: "",
          },
          { categoryId: null, amount: "", note: "" },
        ],
  );
  const amounts = parts.map((p) => parseMoney(p.amount, entry.currency));
  const total = amounts.reduce<number>((sum, a) => sum + Math.abs(a ?? 0), 0);
  const left = Math.abs(entry.amountMinor) - total;
  const valid = left === 0 && parts.length >= 2 && amounts.every((a) => a !== null && a !== 0);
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
            <Button size="sm" disabled={!writable} className="min-w-0 flex-1 justify-between">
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
            disabled={!writable}
            className="w-24 text-right tabular-nums"
            onChange={(e) => update(index, { amount: e.target.value })}
          />
          {writable ? (
            <IconButton
              label="Remove part"
              disabled={parts.length <= 2}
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
                left === 0 ? LABEL : "text-destructive-foreground",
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
              disabled={!valid}
              onClick={() =>
                onSave(
                  parts.map((p, i) => ({
                    categoryId: p.categoryId,
                    amountMinor: sign * Math.abs(amounts[i]!),
                    note: p.note,
                  })),
                )
              }
            >
              Save split
            </Button>
            <Button size="sm" variant="ghost-muted" onClick={saved ? () => onSave([]) : onCancel}>
              {saved ? "Remove split" : "Cancel"}
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}
