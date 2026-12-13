import type { MailAccount } from "@otter/client/mail/types";
import { addressesOf } from "@otter/client/mail/send-from";
import {
  aliasMailboxId,
  aliasMailboxLook,
  aliasMailboxesOf,
} from "@otter/client/mail/alias-mailboxes";
import { ChevronDownIcon } from "lucide-react";
import { AccountPicture } from "../account-picture";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@otter/ui/components/dropdown-menu";

export function FromPicker({
  accounts,
  value,
  address,
  unavailable = false,
  onChange,
}: {
  accounts: MailAccount[];
  value: MailAccount;
  address: string;
  unavailable?: boolean;
  onChange: (accountId: string, address: string) => void;
}) {
  const lookOf = (account: MailAccount, address: string) => {
    const alias = aliasMailboxesOf(account, accounts).find((a) => a.id === aliasMailboxId(address));
    return alias ? aliasMailboxLook(alias) : account;
  };
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              aria-label="Send from"
              className="-ml-1 flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1 py-0.5 text-sm text-foreground outline-none hover:bg-accent-surface focus-visible:ring-2 focus-visible:ring-focus-ring"
            />
          }
        >
          <AccountPicture account={lookOf(value, address)} className="size-4 rounded-sm text-4xs" />
          <span className="truncate">{address}</span>
          <ChevronDownIcon className="size-3.5 shrink-0 text-faint-foreground" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {accounts.flatMap((account) =>
            addressesOf(account).map((each) => (
              <DropdownMenuItem
                key={`${account.id}:${each}`}
                icon={
                  <AccountPicture
                    account={lookOf(account, each)}
                    className="size-4 rounded-sm text-4xs"
                  />
                }
                onClick={() => onChange(account.id, each)}
              >
                {each}
              </DropdownMenuItem>
            )),
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {unavailable ? (
        <span className="ml-2 truncate text-xs text-destructive-foreground">
          No longer one of this mailbox's addresses. Pick another to send.
        </span>
      ) : null}
    </>
  );
}
