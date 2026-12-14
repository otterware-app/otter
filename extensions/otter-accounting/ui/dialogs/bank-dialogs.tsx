import { openLink } from "@otter/otter-web/extension-kit";
import { Dialog } from "@otter/ui/components/dialog";
import { Input } from "@otter/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";
import { toast } from "@otter/ui/components/toast";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { accountingApi, type Feed, type Workspace } from "../../shared/api";
import { errorText, useBankApplication, useRefresh } from "../../shared/hooks";
import { useDialogVisit } from "../actions";
import { BankApplicationDialog } from "./bank-application-dialog";
import type { BankWait } from "./bank-waiter";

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
export function ConnectBankDialog(props: {
  workspace: Workspace;
  accountId?: string;
  bank?: Feed["bank"];
  onWait: (wait: BankWait) => void;
}) {
  const { close } = useDialogVisit();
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

function BankListDialog({
  workspace,
  accountId,
  bank: again,
  ready,
  failure,
  onApplication,
  onWait,
}: {
  workspace: Workspace;
  accountId?: string;
  bank?: Feed["bank"];
  /** The workspace's application is known to be there. */
  onWait: (wait: BankWait) => void;
  ready: boolean;
  failure: unknown;
  /** Absent for who doesn't own the workspace: the application is its owner's. */
  onApplication?: () => void;
}) {
  const refresh = useRefresh();
  const [country, setCountry] = useState(again?.country ?? "BE");
  const [query, setQuery] = useState("");
  const [starting, setStarting] = useState<string | null>(null);
  const banks = useQuery({
    queryKey: ["otter-accounting", "banks", workspace.id, country],
    queryFn: () => accountingApi.banks(workspace.id, country),
    enabled: ready,
    retry: false,
    staleTime: 10 * 60_000,
  });

  const { current, close } = useDialogVisit();
  const busy = useRef(false);
  const connect = async (bank: Feed["bank"]) => {
    if (busy.current || !current()) return;
    busy.current = true;
    setStarting(bank.name);
    try {
      const before = await accountingApi.feeds(workspace.id);
      if (!current()) return;
      const started = await accountingApi.connectBank(workspace.id, { bank, accountId });
      if (!current()) return;
      if (started.url) {
        const tab = openLink(started.url);
        onWait({ workspace: workspace.id, bank, before, accountId, tab });
      } else {
        void refresh(workspace.id);
        toast.success(`${bank.name} is connected`);
      }
      close();
    } catch (error) {
      if (current()) toast.error(errorText(error));
    } finally {
      busy.current = false;
      if (current()) setStarting(null);
    }
  };

  const asked = query.trim().toLowerCase();
  const shown = (banks.data ?? []).filter((b) => b.name.toLowerCase().includes(asked));
  return (
    <Dialog
      open
      size="large"
      title="Connect a bank"
      description="Read only: Otter sees balances and transactions, and can never move money. You sign in at your bank, not here, and can end the permission at any time."
      onOpenChange={(open) => !open && close()}
      secondaryAction={
        onApplication && !starting
          ? { label: "Enable Banking application…", onClick: onApplication }
          : undefined
      }
    >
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
            className="search-field"
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="flex h-72 flex-col overflow-y-auto rounded-xl border border-border/60 p-1">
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
            <p className="py-6 text-center text-sm text-muted-foreground">No bank by that name.</p>
          ) : (
            shown.map((bank) => (
              <button
                key={bank.name}
                type="button"
                disabled={starting !== null}
                onClick={() => void connect(bank)}
                className="flex h-10 shrink-0 cursor-pointer items-center gap-3 rounded-lg px-2 text-left text-sm text-foreground outline-none enabled:hover:bg-accent-surface focus-visible:bg-row-highlight focus-visible:ring-2 focus-visible:ring-focus-ring disabled:cursor-default disabled:opacity-64"
              >
                <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-row-highlight text-xs font-medium">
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
    </Dialog>
  );
}
