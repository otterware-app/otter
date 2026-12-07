import {
  mailApi,
  openLink,
  useOpenWorkspace,
  type MessageTarget,
} from "@otter/otter-web/extension-kit";
import { Button, IconButton } from "@otter/ui/components/button";
import { Dialog } from "@otter/ui/components/dialog";
import { Field } from "@otter/ui/components/field";
import { DraftInput, Input } from "@otter/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";
import { Switch } from "@otter/ui/components/switch";
import { Textarea } from "@otter/ui/components/textarea";
import { toast } from "@otter/ui/components/toast";
import { ToggleGroup, ToggleGroupItem } from "@otter/ui/components/toggle-group";
import { cn } from "@otter/ui/lib/utils";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArchiveIcon, ArchiveRestoreIcon, ChevronDownIcon, PlusIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  accountingApi,
  type Account,
  type BankApplication,
  type Category,
  type Entry,
  type Feed,
  type Proof,
  type ProofSays,
  type Tab,
  type Workspace,
} from "../shared/api";
import {
  ACCOUNT_KINDS,
  TAB_KINDS,
  categoryLabel,
  categoryTree,
  shortDay,
  today,
} from "../shared/filters";
import {
  errorText,
  useCategories,
  useFeeds,
  useAccountingStatus,
  useBankApplication,
  useHistory,
  useOverview,
  useProofMatches,
  useProofs,
  useRefresh,
  useRules,
  useTransfers,
  useWorkspaces,
} from "../shared/hooks";
import { editableMoney, formatMoney, parseMoney } from "../shared/money";
import { openDialog, useChange, useDialog } from "./actions";
import { CategoryPicker } from "./category-picker";
import { ImportDialog } from "./import-dialog";
import { setAccountingOpener } from "./search";

const close = () => openDialog(null);

const EMAIL = "__email__";
const senders = new Set<(email: MessageTarget) => void>();

/** A message's "Send to Accounting": asks what of it to keep as proof, and where. */
export function sendToAccounting(email: MessageTarget): void {
  for (const send of senders) send(email);
}

export function OtterAccountingDialogs() {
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

const CURRENCIES = ["EUR", "USD", "GBP", "CHF", "SEK", "NOK", "DKK", "PLN", "CAD", "AUD", "JPY"];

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

function AccountDialog({ workspace, account }: { workspace: Workspace; account?: Account }) {
  const change = useChange(workspace.id);
  const [name, setName] = useState(account?.name ?? "");
  const [kind, setKind] = useState<Account["kind"]>(account?.kind ?? "bank");
  const [currency, setCurrency] = useState(account?.currency ?? workspace.currency);
  const [institution, setInstitution] = useState(account?.institution ?? "");
  const [number, setNumber] = useState(account?.number ?? "");
  const [opening, setOpening] = useState(
    account ? editableMoney(account.openingMinor, account.currency) : "",
  );
  const negative = account ? account.openingMinor < 0 : false;
  const [pending, setPending] = useState(false);
  const openingMinor = opening.trim() === "" ? 0 : parseMoney(opening, currency);
  const cash = kind === "cash";

  const save = async () => {
    if (openingMinor === null) return;
    setPending(true);
    const fields = {
      name: name.trim(),
      kind,
      institution: cash ? null : institution.trim() || null,
      number: cash ? null : number.trim() || null,
      openingMinor: negative && openingMinor > 0 ? -openingMinor : openingMinor,
    };
    const done = await (account
      ? change(() => accountingApi.updateAccount(workspace.id, account.id, fields), "Account saved")
      : change(
          () => accountingApi.createAccount(workspace.id, { ...fields, currency }),
          `Added ${fields.name}`,
        ));
    setPending(false);
    if (done) close();
  };

  return (
    <Dialog
      open
      title={account ? "Edit account" : "New account"}
      onOpenChange={(open) => !open && !pending && close()}
      confirmLabel={account ? "Save" : "Add account"}
      confirmDisabled={!name.trim() || openingMinor === null || pending}
      onConfirm={save}
      destructiveAction={
        account
          ? {
              label: account.archived ? "Restore" : "Archive",
              onClick: () =>
                void change(
                  () =>
                    accountingApi.updateAccount(workspace.id, account.id, {
                      archived: !account.archived,
                    }),
                  account.archived ? `Restored ${account.name}` : `Archived ${account.name}`,
                ).then((done) => done && close()),
            }
          : undefined
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Name">
          <Input
            autoFocus
            value={name}
            maxLength={120}
            placeholder={cash ? "Wallet" : "Main account"}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Kind">
            <Select
              value={kind}
              items={Object.entries(ACCOUNT_KINDS).map(([value, label]) => ({ value, label }))}
              onValueChange={(next) => next && setKind(next as Account["kind"])}
            >
              <SelectTrigger aria-label="Kind">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(ACCOUNT_KINDS).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Currency">
            <Select
              value={currency}
              disabled={Boolean(account)}
              onValueChange={(next) => next && setCurrency(next)}
            >
              <SelectTrigger aria-label="Currency">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CURRENCIES.map((code) => (
                  <SelectItem key={code} value={code}>
                    {code}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
        {cash ? null : (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Bank">
              <Input
                value={institution}
                maxLength={120}
                placeholder="N26"
                onChange={(e) => setInstitution(e.target.value)}
              />
            </Field>
            <Field label="IBAN or card number">
              <Input value={number} maxLength={64} onChange={(e) => setNumber(e.target.value)} />
            </Field>
          </div>
        )}
        <Field
          label="Opening balance"
          description="What it held before the first entry you import or add."
          error={openingMinor === null ? "Not an amount." : undefined}
        >
          <Input
            inputMode="decimal"
            placeholder="0.00"
            value={opening}
            className="tabular-nums"
            onChange={(e) => setOpening(e.target.value)}
          />
        </Field>
      </div>
    </Dialog>
  );
}

/** Someone the workspace settles up with: who, and what kind of owing it is. */
function TabDialog({ workspace, tab, entry }: { workspace: Workspace; tab?: Tab; entry?: Entry }) {
  const change = useChange(workspace.id);
  const [name, setName] = useState(tab?.name ?? "");
  const [kind, setKind] = useState<Tab["kind"]>(
    tab?.kind ?? (workspace.kind === "holding" ? "owner" : "reimbursement"),
  );
  const [pending, setPending] = useState(false);
  const save = async () => {
    setPending(true);
    const fields = { name: name.trim(), kind };
    const done = tab
      ? await change(() => accountingApi.updateTab(workspace.id, tab.id, fields), "Saved")
      : await change(async () => {
          const made = await accountingApi.createTab(workspace.id, fields);
          return entry
            ? accountingApi.annotate(workspace.id, [entry.id], { tabId: made.data.id })
            : made;
        }, `Added ${fields.name}`);
    setPending(false);
    if (done) close();
  };
  return (
    <Dialog
      open
      title={tab ? "Edit" : "Money owed"}
      description={
        tab
          ? undefined
          : "Someone you settle up with. Put entries on them, and Otter keeps what is owed, whichever way."
      }
      onOpenChange={(open) => !open && !pending && close()}
      confirmLabel={tab ? "Save" : "Add"}
      confirmDisabled={!name.trim() || pending}
      onConfirm={save}
      destructiveAction={
        tab
          ? {
              label: tab.archived ? "Restore" : "Archive",
              onClick: () =>
                void change(
                  () => accountingApi.updateTab(workspace.id, tab.id, { archived: !tab.archived }),
                  tab.archived ? `Restored ${tab.name}` : `Archived ${tab.name}`,
                ).then((done) => done && close()),
            }
          : undefined
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Who">
          <Input
            autoFocus
            value={name}
            maxLength={120}
            placeholder={kind === "owner" ? "Robin's current account" : "Acme"}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        <Field label="What for" description={TAB_KINDS[kind].hint}>
          <Select
            value={kind}
            items={Object.entries(TAB_KINDS).map(([value, { label }]) => ({ value, label }))}
            onValueChange={(value) => value && setKind(value as Tab["kind"])}
          >
            <SelectTrigger aria-label="What for">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(TAB_KINDS).map(([value, { label }]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </div>
    </Dialog>
  );
}

function WorkspaceDialog({
  workspace,
  onCreated,
}: {
  workspace?: Workspace;
  onCreated?: (id: string) => void;
}) {
  const refresh = useRefresh();
  const [name, setName] = useState(workspace?.name ?? "");
  const [kind, setKind] = useState<Workspace["kind"]>("personal");
  const [pending, setPending] = useState(false);
  const save = async () => {
    setPending(true);
    try {
      if (workspace) await accountingApi.renameWorkspace(workspace.id, name.trim());
      else onCreated?.((await accountingApi.createWorkspace({ name: name.trim(), kind })).id);
      await refresh();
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
      title={workspace ? "Rename workspace" : "New workspace"}
      description={
        workspace
          ? undefined
          : "A workspace has its own accounts, ledger, categories and exports. Nothing in it counts in another."
      }
      onOpenChange={(open) => !open && !pending && close()}
      confirmLabel={workspace ? "Rename" : "Create"}
      confirmDisabled={!name.trim() || pending}
      onConfirm={save}
    >
      <div className="flex flex-col gap-4">
        <Field label="Name">
          <Input
            autoFocus
            value={name}
            maxLength={120}
            placeholder={kind === "holding" ? "Holding" : "Flat"}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        {workspace ? null : (
          <Field
            label="For"
            description={
              kind === "holding"
                ? "A company's money: its categories are a company's, and it is never yours to spend."
                : "Your own money, or what you share with others."
            }
          >
            <ToggleGroup
              variant="segmented"
              value={[kind]}
              onValueChange={(value: string[]) =>
                value[0] && setKind(value[0] as Workspace["kind"])
              }
            >
              <ToggleGroupItem value="personal">Personal</ToggleGroupItem>
              <ToggleGroupItem value="holding">Holding</ToggleGroupItem>
            </ToggleGroup>
          </Field>
        )}
      </div>
    </Dialog>
  );
}

function DeleteWorkspaceDialog({
  workspace,
  onDeleted,
}: {
  workspace: Workspace;
  onDeleted: () => void;
}) {
  const refresh = useRefresh();
  const [typed, setTyped] = useState("");
  const [pending, setPending] = useState(false);
  return (
    <Dialog
      open
      title={`Delete ${workspace.name}?`}
      description="Its accounts, every entry and their history are deleted for good, for everyone. Export the workspace first if you may need it."
      onOpenChange={(open) => !open && !pending && close()}
      confirmLabel="Delete workspace"
      confirmVariant="destructive"
      confirmDisabled={typed.trim() !== workspace.name || pending}
      onConfirm={async () => {
        setPending(true);
        try {
          await accountingApi.deleteWorkspace(workspace.id);
          onDeleted();
          await refresh();
          close();
        } catch (error) {
          toast.error(errorText(error));
        } finally {
          setPending(false);
        }
      }}
    >
      <Field label={`Type “${workspace.name}” to delete it`}>
        <Input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} />
      </Field>
    </Dialog>
  );
}

function CategoriesDialog({ workspace }: { workspace: Workspace }) {
  const categories = useCategories(workspace.id).data ?? [];
  const change = useChange(workspace.id);
  const writable = workspace.role !== "viewer";
  const [adding, setAdding] = useState<string | null | undefined>(undefined);
  const archived = categories.filter((c) => c.archived);
  const add = (name: string, parent: Category | null) => {
    setAdding(undefined);
    if (!name) return;
    void change(
      () =>
        accountingApi.createCategory(workspace.id, {
          name,
          kind: parent?.kind ?? "expense",
          parentId: parent?.id ?? null,
        }),
      `Added ${name}`,
    );
  };
  const row = (category: Category, child: boolean) => (
    <div key={category.id} className={cn("group flex h-8 items-center gap-1", child && "pl-5")}>
      <DraftInput
        size="sm"
        value={category.name}
        disabled={!writable}
        aria-label="Category name"
        className={cn(
          "border-transparent bg-transparent hover:border-border/70",
          !child && "font-medium",
        )}
        onCommit={(name) =>
          name &&
          void change(
            () => accountingApi.updateCategory(workspace.id, category.id, { name }),
            "Category renamed",
          )
        }
      />
      {writable ? (
        <IconButton
          label={category.archived ? "Restore" : "Archive"}
          className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
          onClick={() =>
            void change(
              () =>
                accountingApi.updateCategory(workspace.id, category.id, {
                  archived: !category.archived,
                }),
              category.archived ? `Restored ${category.name}` : `Archived ${category.name}`,
            )
          }
        >
          {category.archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
        </IconButton>
      ) : null}
    </div>
  );
  const newRow = (parent: Category | null) => (
    <div className={cn("flex h-8 items-center", parent && "pl-5")}>
      <DraftInput
        autoFocus
        size="sm"
        value=""
        placeholder={parent ? `New in ${parent.name}` : "New category"}
        onCommit={(name) => add(name, parent)}
        onBlur={() => setAdding(undefined)}
      />
    </div>
  );
  return (
    <Dialog
      open
      size="large"
      title="Categories"
      description="Rename them, add your own, or archive what you don't use: an archived category stays on the entries that have it."
      onOpenChange={(open) => !open && close()}
    >
      <div className="-mx-1 flex max-h-[26rem] flex-col overflow-y-auto px-1">
        {categoryTree(categories).map((top) => (
          <div key={top.id} className="flex flex-col pb-1.5">
            <div className="flex items-center">
              <div className="min-w-0 flex-1">{row(top, false)}</div>
              {writable ? (
                <IconButton label={`Add to ${top.name}`} onClick={() => setAdding(top.id)}>
                  <PlusIcon />
                </IconButton>
              ) : null}
            </div>
            {top.children.map((child) => row(child, true))}
            {adding === top.id ? newRow(top) : null}
          </div>
        ))}
        {adding === null ? newRow(null) : null}
        {archived.length ? (
          <div className="flex flex-col border-t border-border/60 pt-2">
            <span className="px-2 pb-1 text-xs text-muted-foreground">Archived</span>
            {archived.map((c) => row(c, false))}
          </div>
        ) : null}
      </div>
      {writable ? (
        <Button size="sm" className="mt-3 self-start" onClick={() => setAdding(null)}>
          <PlusIcon />
          New category
        </Button>
      ) : null}
    </Dialog>
  );
}

/**
 * Keeps an email's attachment, or the email itself, as proof in a workspace. Only what's chosen
 * leaves the mailbox, with where it came from; it waits there to be put on an entry.
 */
function SendToAccounting({ email, onClose }: { email: MessageTarget; onClose: () => void }) {
  const status = useAccountingStatus();
  const connected = status.data?.connected === true;
  const workspaces = (useWorkspaces(connected).data ?? []).filter((w) => w.role !== "viewer");
  const message = useQuery({
    queryKey: ["otter-accounting", "message", email.accountId, email.messageId],
    queryFn: () => mailApi.getMessage(email.accountId, email.messageId),
  });
  const files = (message.data?.attachments ?? []).filter((a) => !a.contentId);
  const [choice, setChoice] = useState<string | null>(null);
  const picked = choice ?? files[0]?.id ?? EMAIL;
  const [where, setWhere] = useState<string | null>(null);
  const workspace =
    workspaces.find((w) => w.id === where) ??
    workspaces.find((w) => w.kind === "personal") ??
    workspaces[0];
  const [pending, setPending] = useState(false);
  const openWorkspace = useOpenWorkspace();
  const refresh = useRefresh();
  const send = async () => {
    if (!workspace) return;
    setPending(true);
    try {
      const kept = await accountingApi.proofFromMessage(workspace.id, {
        accountId: email.accountId,
        messageId: email.messageId,
        ...(picked === EMAIL ? {} : { attachmentId: picked }),
      });
      onClose();
      void refresh(workspace.id);
      toast.success(
        kept.batch
          ? `Sent “${kept.data.name}” to Accounting`
          : `Accounting already has “${kept.data.name}”`,
        {
          action: {
            label: "Open",
            onClick: () => openWorkspace("accounting", { location: workspace.id }),
          },
        },
      );
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog
      open
      title="Send to Accounting"
      description="Keeps it as proof in the workspace you choose, with a way back to this email. It waits there until you put it on an entry."
      onOpenChange={(open) => !open && !pending && onClose()}
      confirmLabel={pending ? "Sending…" : "Send"}
      confirmDisabled={!connected || !workspace || !message.data || pending}
      onConfirm={send}
    >
      {status.data && !connected ? (
        <p className="text-sm text-muted-foreground">Sign in to Otter to use Accounting.</p>
      ) : (
        <div className="flex flex-col gap-4">
          <Field label="What to send">
            <Select
              value={picked}
              items={[
                ...files.map((f) => ({ value: f.id, label: f.filename })),
                { value: EMAIL, label: "The email itself" },
              ]}
              onValueChange={setChoice}
            >
              <SelectTrigger aria-label="What to send">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {files.map((f) => (
                  <SelectItem key={f.id} value={f.id}>
                    {f.filename}
                  </SelectItem>
                ))}
                <SelectItem value={EMAIL}>The email itself</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          {workspaces.length > 1 ? (
            <Field label="Workspace">
              <Select
                value={workspace?.id ?? null}
                items={workspaces.map((w) => ({ value: w.id, label: w.name }))}
                onValueChange={setWhere}
              >
                <SelectTrigger aria-label="Workspace">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {workspaces.map((w) => (
                    <SelectItem key={w.id} value={w.id}>
                      {w.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : null}
        </div>
      )}
    </Dialog>
  );
}

/** The proofs that are on no entry yet: sent from mail, or added without one. */
const saysText = (says: ProofSays) =>
  [
    formatMoney(says.amountMinor, says.currency),
    says.issuedOn && shortDay(says.issuedOn),
    says.merchant,
  ]
    .filter(Boolean)
    .join(" · ");

/**
 * Proof that waits for its entry. One that has been read (by the user here, or by their agent)
 * is shown the entry it looks to be for; matching puts it there.
 */
function ProofsDialog({ workspace }: { workspace: Workspace }) {
  const proofs = useProofs(workspace.id, true);
  const matches = useProofMatches(workspace.id).data ?? [];
  const accounts = useOverview(workspace.id).data?.accounts ?? [];
  const change = useChange(workspace.id);
  const writable = workspace.role !== "viewer";
  const match = (pairs: [string, string][]) =>
    change(
      () => accountingApi.matchProofs(workspace.id, pairs),
      ({ data }) => (data.matched === 1 ? "Matched a receipt" : `Matched ${data.matched} receipts`),
    );
  return (
    <Dialog
      open
      size="large"
      title="Receipts to match"
      description="Proof that isn't on an entry yet. Once a receipt's total is known, Otter finds the entry it's for; your agent can read them for you."
      onOpenChange={(open) => !open && close()}
      {...(writable
        ? {
            confirmLabel: matches.length > 1 ? `Match all ${matches.length}` : "Match",
            confirmDisabled: !matches.length,
            onConfirm: async () => {
              if (await match(matches.map((m) => [m.proof.id, m.entry.id]))) close();
            },
          }
        : {})}
    >
      <div className="flex max-h-[26rem] flex-col overflow-y-auto">
        {proofs.data?.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">Nothing is waiting.</p>
        ) : null}
        {proofs.error ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            {errorText(proofs.error)}
          </p>
        ) : null}
        {(proofs.data ?? []).map((proof) => {
          const entry = matches.find((m) => m.proof.id === proof.id)?.entry;
          return (
            <WaitingProof
              key={proof.id}
              workspace={workspace}
              proof={proof}
              entry={entry}
              account={accounts.find((a) => a.id === entry?.accountId)?.name}
              onMatch={() => entry && void match([[proof.id, entry.id]])}
            />
          );
        })}
      </div>
    </Dialog>
  );
}

function WaitingProof({
  workspace,
  proof,
  entry,
  account,
  onMatch,
}: {
  workspace: Workspace;
  proof: Proof;
  entry: Entry | undefined;
  account: string | undefined;
  onMatch: () => void;
}) {
  const change = useChange(workspace.id);
  const writable = workspace.role !== "viewer";
  const currency = proof.says?.currency ?? workspace.currency;
  const [editing, setEditing] = useState(false);
  const [amount, setAmount] = useState("");
  const [day, setDay] = useState("");
  const [merchant, setMerchant] = useState("");
  const minor = parseMoney(amount, currency);
  const edit = () => {
    setAmount(proof.says ? editableMoney(proof.says.amountMinor, currency) : "");
    setDay(proof.says?.issuedOn ?? "");
    setMerchant(proof.says?.merchant ?? "");
    setEditing(true);
  };
  const save = async () => {
    if (minor === null || minor === 0) return;
    const done = await change(() =>
      accountingApi.describeProof(workspace.id, proof.id, {
        amountMinor: Math.abs(minor),
        currency,
        issuedOn: day || null,
        merchant: merchant.trim() || null,
      }),
    );
    if (done) setEditing(false);
  };
  return (
    <div className="flex flex-col gap-1.5 border-b border-border/40 py-2 last:border-b-0">
      <div className="flex min-h-8 items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm text-foreground">{proof.name}</span>
          <span className="truncate text-xs text-muted-foreground">
            {proof.says
              ? `${saysText(proof.says)} · `
              : proof.origin?.subject
                ? `From “${proof.origin.subject}” · `
                : ""}
            Added {shortDay(proof.addedAt.slice(0, 10))}
          </span>
        </div>
        <Button
          size="xs"
          variant="ghost-muted"
          onClick={() =>
            void accountingApi
              .openProof(workspace.id, proof.id, proof.name)
              .catch((error) => toast.error(errorText(error)))
          }
        >
          Open
        </Button>
        {writable && !editing ? (
          <Button size="xs" variant="ghost-muted" onClick={edit}>
            {proof.says ? "Edit" : "What it says…"}
          </Button>
        ) : null}
        {writable ? (
          <Button
            size="xs"
            variant="ghost-muted"
            onClick={() =>
              void change(
                () => accountingApi.removeProof(workspace.id, proof.id),
                `Removed ${proof.name}`,
              )
            }
          >
            Remove
          </Button>
        ) : null}
      </div>
      {editing ? (
        <form
          className="flex flex-col gap-2 pb-1"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="flex items-end gap-2">
            <Field label="Total" className="w-28">
              <Input
                autoFocus
                inputMode="decimal"
                placeholder="0.00"
                value={amount}
                className="text-right tabular-nums"
                onChange={(e) => setAmount(e.target.value)}
              />
            </Field>
            <Field label="Dated" className="w-40">
              <Input
                type="date"
                value={day}
                max="9999-12-31"
                onChange={(e) => setDay(e.target.value)}
              />
            </Field>
            <Field label="From" className="min-w-0 flex-1">
              <Input
                value={merchant}
                maxLength={200}
                placeholder="Who issued it"
                onChange={(e) => setMerchant(e.target.value)}
              />
            </Field>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost-muted" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={minor === null || minor === 0}>
              Save
            </Button>
          </div>
        </form>
      ) : entry ? (
        <div className="flex min-h-8 items-center gap-3 rounded-md bg-muted/50 py-1 pr-1 pl-3">
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            Looks like {shortDay(entry.bookedOn)} · {entry.merchant ?? entry.description}
            {account ? ` · ${account}` : ""}
          </span>
          <span className="text-xs text-foreground tabular-nums">
            {formatMoney(entry.amountMinor, entry.currency)}
          </span>
          {writable ? (
            <Button size="xs" onClick={onMatch}>
              Match
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

const COUNTRIES: Record<string, string> = {
  BE: "Belgium",
  DE: "Germany",
  FR: "France",
  NL: "Netherlands",
  LU: "Luxembourg",
  LT: "Lithuania (Revolut)",
  ES: "Spain",
  IT: "Italy",
  AT: "Austria",
  IE: "Ireland",
  PT: "Portugal",
  FI: "Finland",
  SE: "Sweden",
  DK: "Denmark",
  NO: "Norway",
  PL: "Poland",
};

/**
 * Connects a bank, read only: the user picks it, gives consent at the bank itself, and comes
 * back to an account that keeps itself up to date. Otter never sees the bank's sign-in.
 */
function ConnectBankDialog(props: {
  workspace: Workspace;
  accountId?: string;
  bank?: Feed["bank"];
}) {
  // A workspace's banks are reached through its owner's application: only they are asked for it.
  const owner = props.workspace.role === "owner";
  const application = useBankApplication(owner);
  const [changing, setChanging] = useState(false);
  if (owner && application.data && (application.data.appId === null || changing))
    return (
      <BankApplicationDialog
        application={application.data}
        onDone={() => setChanging(false)}
        onLeave={application.data.appId ? () => setChanging(false) : close}
      />
    );
  return (
    <BankListDialog
      {...props}
      ready={!owner || Boolean(application.data)}
      failure={owner ? application.error : null}
      onApplication={owner ? () => setChanging(true) : undefined}
    />
  );
}

/** Settings' way to it: set up, replace or remove, with no bank to connect after. */
function OwnBankApplicationDialog() {
  const application = useBankApplication();
  return application.data ? (
    <BankApplicationDialog application={application.data} onDone={close} onLeave={close} />
  ) : null;
}

/**
 * Your own application with Enable Banking, the licensed service that reaches the banks. You
 * make it there (free for your own accounts) and bring its id and key, once: every workspace you
 * own uses it, and no application of Otter's stands in.
 */
function BankApplicationDialog({
  application,
  onDone,
  onLeave,
}: {
  application: BankApplication;
  /** Saved: what comes next. */
  onDone: () => void;
  /** Left without saving. */
  onLeave: () => void;
}) {
  const refresh = useRefresh();
  const file = useRef<HTMLInputElement>(null);
  const [appId, setAppId] = useState(application.appId ?? "");
  const [privateKey, setPrivateKey] = useState("");
  const [pending, setPending] = useState(false);
  // The dialog closes itself once saved: that goes on to what comes next.
  const saved = useRef(false);
  const leave = () => (saved.current ? onDone() : onLeave());
  const run = async (work: () => Promise<unknown>, done: string, then: () => void) => {
    setPending(true);
    try {
      await work();
      await refresh();
      toast.success(done);
      then();
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog
      open
      size="large"
      title="Your Enable Banking application"
      description="Banks are reached through Enable Banking, a licensed service, as an application that is yours: free for your own accounts, and nobody else's stands in. You set it up once, for every workspace you own. Otter keeps its key sealed, to sync for you."
      onOpenChange={(open) => !open && !pending && leave()}
      confirmLabel={pending ? "Checking…" : "Save"}
      confirmDisabled={appId.trim().length < 8 || privateKey.trim().length < 200 || pending}
      onConfirm={() =>
        run(
          () =>
            accountingApi.setBankApplication({
              appId: appId.trim(),
              privateKey: privateKey.trim(),
            }),
          "Your Enable Banking application is set",
          () => {
            saved.current = true;
            onDone();
          },
        )
      }
      destructiveAction={
        application.appId
          ? {
              label: "Remove",
              onClick: () =>
                void run(
                  () => accountingApi.removeBankApplication(),
                  "Removed. Its bank connections have ended; their entries stay.",
                  close,
                ),
            }
          : undefined
      }
    >
      <div className="flex flex-col gap-4">
        <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-body text-muted-foreground">
          <li>
            Sign up at{" "}
            <button
              type="button"
              className="text-foreground underline underline-offset-2"
              onClick={() => openLink("https://enablebanking.com/")}
            >
              enablebanking.com
            </button>{" "}
            and add an application for production.
          </li>
          <li>
            Give it this redirect URL:
            <span className="mt-1 flex items-center gap-1.5">
              <code className="min-w-0 flex-1 rounded-md bg-foreground/[0.06] px-2 py-1 text-xs break-all text-foreground select-all">
                {application.redirectUrl}
              </code>
              <Button
                size="xs"
                onClick={() =>
                  void navigator.clipboard.writeText(application.redirectUrl).then(
                    () => toast.success("Copied"),
                    () => toast.error("Couldn't copy it."),
                  )
                }
              >
                Copy
              </Button>
            </span>
          </li>
          <li>
            Add your own bank accounts to it there: that is what makes it work without a contract.
          </li>
          <li>Bring its application ID and the private key it gave you.</li>
        </ol>
        <Field label="Application ID">
          <Input
            value={appId}
            maxLength={100}
            font="mono"
            placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
            onChange={(e) => setAppId(e.target.value)}
          />
        </Field>
        <Field
          label="Private key"
          description={
            application.appId
              ? "Kept sealed and never shown again. Paste it only to replace it."
              : "The .pem file. Kept sealed for this workspace, and never shown again."
          }
        >
          <div className="flex flex-col gap-1.5">
            <Textarea
              value={privateKey}
              spellCheck={false}
              placeholder="-----BEGIN PRIVATE KEY-----"
              className="max-h-24 min-h-16 font-mono text-xs"
              onChange={(e) => setPrivateKey(e.target.value)}
            />
            <input
              ref={file}
              type="file"
              accept=".pem,.key,.txt"
              className="hidden"
              onChange={(e) => {
                void e.target.files?.[0]?.text().then(setPrivateKey);
                e.target.value = "";
              }}
            />
            <Button size="xs" className="self-start" onClick={() => file.current?.click()}>
              Choose the key file…
            </Button>
          </div>
        </Field>
      </div>
    </Dialog>
  );
}

function BankListDialog({
  workspace,
  accountId,
  bank: again,
  ready,
  failure,
  onApplication,
}: {
  workspace: Workspace;
  accountId?: string;
  bank?: Feed["bank"];
  /** The workspace's application is known to be there. */
  ready: boolean;
  failure: unknown;
  /** Absent for who doesn't own the workspace: the application is its owner's. */
  onApplication?: () => void;
}) {
  const refresh = useRefresh();
  const [country, setCountry] = useState(again?.country ?? "BE");
  const [query, setQuery] = useState("");
  const [waiting, setWaiting] = useState<{ bank: string; before: string } | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const banks = useQuery({
    queryKey: ["otter-accounting", "banks", workspace.id, country],
    queryFn: () => accountingApi.banks(workspace.id, country),
    enabled: ready,
    retry: false,
    staleTime: 10 * 60_000,
  });
  const feeds = useFeeds(workspace.id, waiting !== null);
  // What the connections were when the bank was opened: any change since is the one being made.
  const now = JSON.stringify(
    (feeds.data ?? []).map((f) => [f.id, f.status, f.validUntil, f.lastSyncedAt]),
  );
  const connected = (bank: string) => {
    void refresh(workspace.id);
    toast.success(`${bank} is connected`);
    close();
  };
  useEffect(() => {
    if (waiting && feeds.data && now !== waiting.before) connected(waiting.bank);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- runs when the connections change.
  }, [now, waiting]);

  const connect = async (bank: Feed["bank"]) => {
    setStarting(bank.name);
    try {
      const started = await accountingApi.connectBank(workspace.id, { bank, accountId });
      if (started.url) {
        setWaiting({ bank: bank.name, before: now });
        openLink(started.url);
      } else connected(bank.name);
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setStarting(null);
    }
  };

  const asked = query.trim().toLowerCase();
  const shown = (banks.data ?? []).filter((b) => b.name.toLowerCase().includes(asked));
  return (
    <Dialog
      open
      size="large"
      title={waiting ? `Finish at ${waiting.bank}` : "Connect a bank"}
      description={
        waiting
          ? "Your bank opened in the browser. Sign in there and allow Otter to read the account. This closes by itself when it's done."
          : "Read only: Otter sees balances and transactions, and can never move money. You sign in at your bank, not here, and can end the permission at any time."
      }
      onOpenChange={(open) => !open && close()}
      secondaryAction={
        waiting || !onApplication
          ? undefined
          : { label: "Enable Banking application…", onClick: onApplication }
      }
    >
      {waiting ? (
        <p className="py-6 text-center text-sm text-muted-foreground">
          Waiting for {waiting.bank}…
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-[11rem_minmax(0,1fr)] gap-2">
            <Select
              value={country}
              items={Object.entries(COUNTRIES).map(([value, label]) => ({ value, label }))}
              onValueChange={(next) => next && setCountry(next)}
            >
              <SelectTrigger aria-label="Country">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(COUNTRIES).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Input
              autoFocus
              value={query}
              placeholder="Search banks"
              aria-label="Search banks"
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="flex h-72 flex-col overflow-y-auto rounded-lg border border-border/60">
            {failure ? (
              <p className="px-4 py-6 text-center text-sm text-muted-foreground">
                {errorText(failure)}
              </p>
            ) : banks.isPending ? (
              <p className="py-6 text-center text-sm text-muted-foreground">Loading banks…</p>
            ) : banks.error ? (
              <p className="px-4 py-6 text-center text-sm text-muted-foreground">
                {errorText(banks.error)}
              </p>
            ) : shown.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                No bank by that name.
              </p>
            ) : (
              shown.map((bank) => (
                <button
                  key={bank.name}
                  type="button"
                  disabled={starting !== null}
                  onClick={() => void connect(bank)}
                  className="flex h-10 shrink-0 items-center gap-3 border-b border-border/40 px-3 text-left text-sm text-foreground outline-none last:border-b-0 hover:bg-foreground/[0.04] focus-visible:bg-foreground/[0.06] disabled:opacity-64"
                >
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-foreground/[0.06] text-xs font-medium">
                    {bank.name[0]}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{bank.name}</span>
                  <span className="text-xs text-muted-foreground">
                    {starting === bank.name ? "Opening…" : ""}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}

/** The words a rule would look for, from an entry: the bank's, without what changes each time. */
const ruleText = (entry: Entry) =>
  (entry.counterparty ?? entry.description)
    .replace(/\b\d[\d./-]*\b/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** A rule from an entry decided by hand: tried against the ledger before it is made. */
function RuleDialog({ workspace, entry }: { workspace: Workspace; entry: Entry }) {
  const categories = useCategories(workspace.id).data ?? [];
  const change = useChange(workspace.id);
  const [text, setText] = useState(() => ruleText(entry));
  const [categoryId, setCategoryId] = useState(entry.categoryId);
  const [merchant, setMerchant] = useState(entry.merchant ?? "");
  const [past, setPast] = useState(true);
  const [pending, setPending] = useState(false);
  const asked = text.trim();
  const preview = useQuery({
    queryKey: ["otter-accounting", "rule-preview", workspace.id, asked],
    queryFn: () => accountingApi.previewRule(workspace.id, { text: asked }),
    enabled: asked.length >= 2,
    retry: false,
    placeholderData: (last) => last,
  });
  const found = asked.length >= 2 ? preview.data : undefined;
  return (
    <Dialog
      open
      size="large"
      title="Always categorize like this"
      description="A rule decides the entries it matches as they arrive. What you decide by hand always wins."
      onOpenChange={(open) => !open && !pending && close()}
      confirmLabel="Create rule"
      confirmDisabled={asked.length < 2 || (!categoryId && !merchant.trim()) || pending}
      onConfirm={async () => {
        setPending(true);
        const done = await change(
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
        );
        setPending(false);
        if (done) close();
      }}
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
              <div className="max-h-44 overflow-y-auto rounded-lg border border-border/60">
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

function RulesDialog({ workspace }: { workspace: Workspace }) {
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
