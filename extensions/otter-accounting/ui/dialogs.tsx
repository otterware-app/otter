import { useOpenWorkspace, type MessageTarget } from "@otter/otter-web/extension-kit";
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
import { toast } from "@otter/ui/components/toast";
import { ToggleGroup, ToggleGroupItem } from "@otter/ui/components/toggle-group";
import { cn } from "@otter/ui/lib/utils";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDownIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { accountingApi, type Entry, type Workspace } from "../shared/api";
import { categoryLabel, shortDay, today } from "../shared/filters";
import { errorText, useCategories, useHistory, useOverview, useTransfers } from "../shared/hooks";
import { editableMoney, formatMoney, parseMoney } from "../shared/money";
import { close, useChange, useDialog } from "./actions";
import { CategoryPicker } from "./category-picker";
import { ImportDialog } from "./import-dialog";
import { setAccountingOpener } from "./search";
import { BankWaiter, ConnectBankDialog, OwnBankApplicationDialog } from "./bank-dialogs";
import { ProofsDialog, SendToAccounting, senders } from "./proof-dialogs";
import { RuleDialog, RulesDialog } from "./rule-dialogs";
import {
  AccountDialog,
  CategoriesDialog,
  DeleteWorkspaceDialog,
  TabDialog,
  WorkspaceDialog,
} from "./workspace-dialogs";

export function OtterAccountingDialogs() {
  return (
    <>
      <BankWaiter />
      <AccountingDialog />
    </>
  );
}

function AccountingDialog() {
  const dialog = useDialog();
  const [email, setEmail] = useState<MessageTarget | null>(null);
  const openWorkspace = useOpenWorkspace();
  useEffect(() => {
    setAccountingOpener((location, item) => openWorkspace("accounting", { location, item }));
    return () => setAccountingOpener(null);
  }, [openWorkspace]);
  useEffect(() => {
    senders.add(setEmail);
    return () => void senders.delete(setEmail);
  }, []);
  if (email) return <SendToAccounting email={email} onClose={() => setEmail(null)} />;
  if (!dialog) return null;
  if (dialog.type === "entry") return <EntryDialog {...dialog} />;
  if (dialog.type === "account") return <AccountDialog {...dialog} />;
  if (dialog.type === "tab") return <TabDialog {...dialog} />;
  if (dialog.type === "import") return <ImportDialog {...dialog} />;
  if (dialog.type === "categories") return <CategoriesDialog {...dialog} />;
  if (dialog.type === "history") return <HistoryDialog {...dialog} />;
  if (dialog.type === "transfers") return <TransfersDialog {...dialog} />;
  if (dialog.type === "rules") return <RulesDialog {...dialog} />;
  if (dialog.type === "proofs") return <ProofsDialog {...dialog} />;
  if (dialog.type === "bankApplication") return <OwnBankApplicationDialog />;
  if (dialog.type === "connect") return <ConnectBankDialog {...dialog} />;
  if (dialog.type === "rule") return <RuleDialog {...dialog} />;
  if (dialog.type === "workspace") return <WorkspaceDialog {...dialog} />;
  return <DeleteWorkspaceDialog {...dialog} />;
}

function EntryDialog({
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
  const change = useChange(workspace.id);
  const qc = useQueryClient();
  const [account, setAccount] = useState<string | null>(entry?.accountId ?? accountId ?? null);
  // A new entry is cash, mostly: the wallet is the first guess.
  const chosen =
    accounts.find((a) => a.id === account) ??
    accounts.find((a) => a.kind === "cash") ??
    accounts[0];
  const [out, setOut] = useState(entry ? entry.amountMinor <= 0 : true);
  const [amount, setAmount] = useState(
    entry ? editableMoney(entry.amountMinor, entry.currency) : "",
  );
  const [description, setDescription] = useState(entry?.description ?? "");
  const [day, setDay] = useState(entry?.bookedOn ?? today());
  const [categoryId, setCategoryId] = useState<string | null>(entry?.categoryId ?? null);
  // Kept for the dialog's life: sending it again, after a failure, adds one entry.
  const [key] = useState(() => crypto.randomUUID());
  const [pending, setPending] = useState(false);
  const minor = chosen ? parseMoney(amount, chosen.currency) : null;
  const valid = chosen && minor !== null && minor !== 0 && description.trim() && day;

  const save = async () => {
    if (!chosen || minor === null) return;
    setPending(true);
    const facts = {
      accountId: chosen.id,
      bookedOn: day,
      amountMinor: (out ? -1 : 1) * Math.abs(minor),
      description: description.trim(),
    };
    try {
      if (entry) {
        const done = await change(
          () => accountingApi.amendEntry(workspace.id, entry.id, facts),
          "Entry saved",
        );
        if (done) close();
        return;
      }
      const added = await accountingApi.addEntry(workspace.id, { ...facts, categoryId, key });
      if (added.waiting) {
        await qc.invalidateQueries({ queryKey: ["otter-accounting", "waiting"] });
        toast.success("Kept here. It's sent when Accounting can be reached.");
      } else await change(async () => added, "Entry added");
      close();
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      open
      title={entry ? "Edit entry" : "Add entry"}
      onOpenChange={(open) => !open && !pending && close()}
      confirmLabel={pending ? "Saving…" : entry ? "Save" : "Add"}
      confirmDisabled={!valid || pending}
      onConfirm={save}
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

function TransfersDialog({ workspace }: { workspace: Workspace }) {
  const transfers = useTransfers(workspace.id, true);
  const accounts = useOverview(workspace.id).data?.accounts ?? [];
  const change = useChange(workspace.id);
  const list = transfers.data ?? [];
  const name = (id: string) => accounts.find((a) => a.id === id)?.name ?? "";
  const pair = (pairs: [string, string][]) =>
    change(
      () => accountingApi.pairTransfers(workspace.id, pairs),
      ({ data }) => (data.paired === 1 ? "Paired a transfer" : `Paired ${data.paired} transfers`),
    );
  return (
    <Dialog
      open
      size="large"
      title="Transfers to pair"
      description="Money that left one of your accounts as the same amount reached another. Paired, it is neither spending nor income."
      onOpenChange={(open) => !open && close()}
      confirmLabel={list.length > 1 ? `Pair all ${list.length}` : "Pair"}
      confirmDisabled={!list.length}
      onConfirm={async () => {
        if (await pair(list.map((t) => [t.out.id, t.in.id]))) close();
      }}
    >
      <div className="flex max-h-[24rem] flex-col overflow-y-auto">
        {transfers.data?.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Nothing left to pair.</p>
        ) : null}
        {transfers.error ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {errorText(transfers.error)}
          </p>
        ) : null}
        {list.map((t) => (
          <div
            key={t.out.id}
            className="flex min-h-11 items-center gap-3 border-b border-border/40 py-1.5 last:border-b-0"
          >
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-sm text-foreground">
                {name(t.out.accountId)} → {name(t.in.accountId)}
              </span>
              <span className="truncate text-xs text-muted-foreground">
                {shortDay(t.out.bookedOn)}
                {t.in.bookedOn === t.out.bookedOn
                  ? ""
                  : `, arrived ${shortDay(t.in.bookedOn)}`} ·{" "}
                {t.out.description}
              </span>
            </div>
            <span className="text-sm text-foreground tabular-nums">
              {formatMoney(t.in.amountMinor, t.in.currency)}
            </span>
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => void pair([[t.out.id, t.in.id]])}
            >
              Pair
            </Button>
          </div>
        ))}
      </div>
    </Dialog>
  );
}

function HistoryDialog({ workspace }: { workspace: Workspace }) {
  const history = useHistory(workspace.id, true);
  const change = useChange(workspace.id);
  const writable = workspace.role !== "viewer";
  return (
    <Dialog
      open
      size="large"
      title="History"
      description="Every change to this workspace, newest first. Undoing one leaves what has changed again since as it is."
      onOpenChange={(open) => !open && close()}
    >
      <div className="flex max-h-[26rem] flex-col overflow-y-auto">
        {history.data?.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Nothing has changed yet.</p>
        ) : null}
        {history.error ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {errorText(history.error)}
          </p>
        ) : null}
        {(history.data ?? []).map((batch) => {
          // Taking back an undo does the change again.
          const redo = batch.summary.startsWith("Undid: ");
          return (
            <div
              key={batch.batch}
              className="flex min-h-11 items-center gap-3 border-b border-border/40 py-1.5 last:border-b-0"
            >
              <div className="flex min-w-0 flex-1 flex-col">
                <span
                  className={cn(
                    "truncate text-sm",
                    batch.undone ? "text-muted-foreground line-through" : "text-foreground",
                  )}
                >
                  {batch.summary}
                </span>
                <span className="text-xs text-muted-foreground">
                  {batch.actor.name} ·{" "}
                  {new Date(batch.at).toLocaleString(undefined, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })}
                </span>
              </div>
              {writable && !batch.undone ? (
                <Button
                  size="xs"
                  variant="ghost-muted"
                  onClick={() =>
                    void change(
                      () => accountingApi.undo(workspace.id, batch.batch),
                      redo ? "Redone" : "Undone",
                    )
                  }
                >
                  {redo ? "Redo" : "Undo"}
                </Button>
              ) : null}
            </div>
          );
        })}
      </div>
    </Dialog>
  );
}
