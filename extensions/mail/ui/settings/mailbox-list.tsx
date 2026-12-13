import { getAccountDisplayName } from "@otter/client/account-style";
import { memberName, type CustomMailbox } from "../../client/custom-mailboxes";
import { useSyncStatus } from "../../client/hooks";
import type { MailAccount } from "../../client/types";
import { SettingsSection } from "@otter/ui/components/settings";
import { Switch } from "@otter/ui/components/switch";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import { ChevronRightIcon, GripVerticalIcon } from "lucide-react";
import { useState } from "react";
import { StatusText, accountStatus } from "../sync-health";
import {
  arrangementKey,
  moveMailbox,
  setMailboxArrangement,
  setMailboxOn,
  tabDetail,
  tabLook,
  tabName,
  type MailboxArrangement,
  type MailboxTab,
} from "@otter/otter-web/extension-kit/mailboxes";
import { AccountAvatar } from "@otter/otter-web/extension-kit/settings/account-appearance";
import { searchableSetting } from "@otter/otter-web/extension-kit/settings/settings-catalog";

/** Every mailbox in the sidebar's order, dragged into another, each turned on or off. */
export function MailboxList({
  tabs,
  arrangement,
  customs,
  accounts,
  onOpen,
}: {
  tabs: MailboxTab[];
  arrangement: MailboxArrangement;
  customs: CustomMailbox[];
  accounts: MailAccount[];
  onOpen: (tab: MailboxTab) => void;
}) {
  const [dragged, setDragged] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null);
  const isOn = (key: string) => !arrangement.off.includes(key);
  const endDrag = () => {
    setDragged(null);
    setDrop(null);
  };
  return (
    <SettingsSection
      {...searchableSetting("mailboxes")}
      description="What the sidebar shows, in its order: drag one to move it. A mailbox turned off is hidden, and an account's stops syncing, on every device."
    >
      {tabs.map((tab) => {
        const key = arrangementKey(tab);
        const parentOn = !tab.alias || isOn(tab.account.email);
        const on = isOn(key) && parentOn;
        const dropHere = drop?.id === tab.id ? drop : null;
        return (
          <div
            key={tab.id}
            data-slot="settings-row"
            draggable
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", tabName(tab));
              setDragged(tab.id);
            }}
            onDragEnd={endDrag}
            onDragOver={(e) => {
              if (!dragged) return;
              e.preventDefault();
              if (dragged === tab.id) return setDrop(null);
              const box = e.currentTarget.getBoundingClientRect();
              setDrop({ id: tab.id, after: e.clientY > box.top + box.height / 2 });
            }}
            onDrop={(e) => {
              if (!dragged) return;
              e.preventDefault();
              const from = tabs.find((t) => t.id === dragged);
              if (drop && from) {
                setMailboxArrangement(
                  moveMailbox(
                    accounts,
                    arrangement,
                    customs,
                    arrangementKey(from),
                    key,
                    drop.after,
                  ),
                );
              }
              endDrag();
            }}
            className={cn(
              "group relative flex min-h-[60px] items-center gap-3 py-2.5 pr-4 pl-2 hover:bg-foreground/[0.03]",
              dragged === tab.id && "opacity-40",
            )}
          >
            {dropHere ? (
              <span
                aria-hidden
                className={cn(
                  "pointer-events-none absolute inset-x-2 z-20 h-0.5 rounded-full bg-primary",
                  dropHere.after ? "-bottom-px" : "-top-px",
                )}
              />
            ) : null}
            <button
              type="button"
              className="absolute inset-0 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring"
              onClick={() => onOpen(tab)}
              aria-label={`Open ${tabName(tab)}`}
            />
            <GripVerticalIcon
              aria-hidden
              className="pointer-events-none size-4 shrink-0 cursor-grab text-muted-foreground/50 group-hover:text-muted-foreground"
            />
            <span className={cn("pointer-events-none contents", !on && "[&>*]:opacity-50")}>
              <AccountAvatar account={tabLook(tab)} size="lg" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-foreground">{tabName(tab)}</span>
                <span className="flex min-w-0 items-center gap-1.5 text-body leading-[18px] text-muted-foreground">
                  <TabDescription tab={tab} />
                  {on ? null : (
                    <>
                      <span aria-hidden>·</span>
                      <span className="shrink-0">Turned off</span>
                    </>
                  )}
                </span>
              </span>
            </span>
            <HintTooltip
              label={
                !parentOn
                  ? `Turn ${getAccountDisplayName(tab.account!)} on first`
                  : on
                    ? "Turn off"
                    : "Turn on"
              }
            >
              <span className="relative z-10 flex">
                <Switch
                  checked={on}
                  disabled={!parentOn}
                  onCheckedChange={(next) => setMailboxOn(key, next)}
                  aria-label={`${tabName(tab)} on`}
                />
              </span>
            </HintTooltip>
            <ChevronRightIcon className="pointer-events-none size-4 shrink-0 text-muted-foreground" />
          </div>
        );
      })}
    </SettingsSection>
  );
}

function TabDescription({ tab }: { tab: MailboxTab }) {
  if (tab.custom) {
    const names = tab.members.map(memberName);
    return (
      <span className="min-w-0 shrink truncate">
        {tab.custom.mailboxes === "all"
          ? "Every mailbox"
          : names.length > 0
            ? new Intl.ListFormat("en-GB").format(names)
            : "No mailboxes"}
      </span>
    );
  }
  if (tab.alias) {
    return (
      <span className="min-w-0 shrink truncate">
        {tab.alias.alias.address} · {tabDetail(tab)}
      </span>
    );
  }
  return <AccountDescription account={tab.account} />;
}

function AccountDescription({ account }: { account: MailAccount }) {
  const sync = useSyncStatus(account.id) ?? undefined;
  return (
    <>
      <span className="min-w-0 shrink truncate">{account.email}</span>
      <span aria-hidden>·</span>
      <StatusText status={accountStatus(account, sync)} className="shrink-0" />
    </>
  );
}
