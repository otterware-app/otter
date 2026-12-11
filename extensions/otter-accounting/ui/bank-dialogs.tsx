import { closeTab, openLink, setTabWaiting } from "@otter/otter-web/extension-kit";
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
import { Textarea } from "@otter/ui/components/textarea";
import { toast } from "@otter/ui/components/toast";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { accountingApi, type BankApplication, type Feed, type Workspace } from "../shared/api";
import { errorText, useFeeds, useBankApplication, useRefresh } from "../shared/hooks";
import { close } from "./actions";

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
export function OwnBankApplicationDialog() {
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
  const [starting, setStarting] = useState<string | null>(null);
  const banks = useQuery({
    queryKey: ["otter-accounting", "banks", workspace.id, country],
    queryFn: () => accountingApi.banks(workspace.id, country),
    enabled: ready,
    retry: false,
    staleTime: 10 * 60_000,
  });

  const connect = async (bank: Feed["bank"]) => {
    setStarting(bank.name);
    try {
      const before = snapshot(await accountingApi.feeds(workspace.id));
      const started = await accountingApi.connectBank(workspace.id, { bank, accountId });
      close();
      if (started.url) {
        const tab = openLink(started.url);
        waitForBank({ workspace: workspace.id, bank: bank.name, before, tab });
      } else {
        void refresh(workspace.id);
        toast.success(`${bank.name} is connected`);
      }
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
      title="Connect a bank"
      description="Read only: Otter sees balances and transactions, and can never move money. You sign in at your bank, not here, and can end the permission at any time."
      onOpenChange={(open) => !open && close()}
      secondaryAction={
        onApplication ? { label: "Enable Banking application…", onClick: onApplication } : undefined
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
            <p className="py-6 text-center text-sm text-muted-foreground">No bank by that name.</p>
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
    </Dialog>
  );
}

/**
 * A bank being connected: its page is open, and the connections are watched until they change.
 * `tab`: the browser panel's tab it opened in, or null when it opened in another browser.
 */
type BankWait = { workspace: string; bank: string; before: string; tab: string | null };

let bankWait: BankWait | null = null;
const waitListeners = new Set<() => void>();

function waitForBank(next: BankWait | null) {
  bankWait = next;
  for (const listener of waitListeners) listener();
}

// What the connections were when the bank was opened: any change since is the one being made.
const snapshot = (feeds: Feed[]) =>
  JSON.stringify(feeds.map((f) => [f.id, f.status, f.validUntil, f.lastSyncedAt]));

/**
 * Waits for the bank without a dialog in the way: the bank's page is where the user signs in.
 * A bar over that page says what it waits for, and the page closes once the bank is connected;
 * in another browser, a toast in Otter says it.
 */
export function BankWaiter() {
  const wait = useSyncExternalStore(
    (listener) => {
      waitListeners.add(listener);
      return () => void waitListeners.delete(listener);
    },
    () => bankWait,
  );
  return wait ? <Waiting key={`${wait.workspace}:${wait.bank}`} {...wait} /> : null;
}

function Waiting({ workspace, bank, before, tab }: BankWait) {
  const refresh = useRefresh();
  const feeds = useFeeds(workspace, true);
  const now = feeds.data ? snapshot(feeds.data) : null;
  useEffect(() => {
    const stop = () => waitForBank(null);
    const giveUp = setTimeout(stop, 15 * 60_000);
    if (tab) {
      setTabWaiting(tab, {
        text: `Sign in to ${bank} and allow Otter to read your accounts.`,
        onStop: stop,
      });
      return () => {
        clearTimeout(giveUp);
        setTabWaiting(tab, null);
      };
    }
    const id = toast.loading(`Finish at ${bank}`, {
      description: "Sign in at your bank and allow Otter to read the account.",
      action: { label: "Stop waiting", onClick: stop },
      onClose: stop,
    });
    return () => {
      clearTimeout(giveUp);
      toast.close(id);
    };
  }, [bank, tab]);
  useEffect(() => {
    if (now === null || now === before) return;
    void refresh(workspace);
    toast.success(`${bank} is connected`);
    waitForBank(null);
    if (tab) closeTab(tab);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- runs when the connections change.
  }, [now]);
  return null;
}
