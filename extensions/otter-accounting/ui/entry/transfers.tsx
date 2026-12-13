import { Button } from "@otter/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { ArrowLeftRightIcon, WalletIcon } from "lucide-react";
import type { Account } from "../../shared/api";
import { shortDay } from "../../shared/filters";
import { useEntry, useTransfers } from "../../shared/hooks";
import { accountingApi, type EntryDetail, type Workspace } from "../../shared/api";
import { useChange } from "../actions";

/** The other side of a transfer: where the money went, or came from. */
export function PairedWith({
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
export function TransferMenu({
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
