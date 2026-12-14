import { useState, type ReactNode } from "react";
import { ChevronDownIcon, PlusIcon, SearchIcon, SquarePenIcon } from "lucide-react";
import type { ShellSidebarProps } from "@otter/otter-web/extension-kit";
import { tabName, type MailboxTab } from "@otter/otter-web/extension-kit/mailboxes";
import { loadList, saveList } from "@otter/otter-web/extension-kit/modules/local-lists";
import { inNewWindow } from "@otter/otter-web/extension-kit/new-window-click";
import { PLACE } from "@otter/otter-web/extension-kit/place-menu";
import { useSidebarLayout } from "@otter/otter-web/extension-kit/shell/sidebar-layout";
import { useInboxUnread, type MailboxOption } from "@otter/otter-web/extension-kit/shell/top-bar";
import {
  SidebarCollapse,
  SidebarAction,
  sidebarRowClassName,
  SidebarBody,
  SidebarSwitcher,
  SidebarBadge,
} from "@otter/ui/components/sidebar";
import { toast } from "@otter/ui/components/toast";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@otter/ui/components/context-menu";
import { cn } from "@otter/ui/lib/utils";
import { useAddAccount } from "../client/hooks";
import { AccountPicture } from "./account-picture";
import { CustomMailboxFolders, MailboxFolders } from "./accounts-sidebar";
import { AddMailboxMenu } from "./add-mailbox";
import { ScheduledMailButton } from "./mail-schedule";

const CLOSED_MAILBOXES_KEY = "otter:closed-mailboxes";

export function MailSidebar({
  tabs,
  options,
  mailbox,
  spaceId,
  location: labelId,
  composing,
  searching,
  onGo,
  onMoveMailbox,
  onCompose,
  onSearch,
  onOpenSettings,
}: ShellSidebarProps) {
  const all = useSidebarLayout().mailboxes === "all" && options.length > 1;
  return (
    <>
      <div className="flex shrink-0 flex-col pt-(--sidebar-content-inset)">
        <SidebarAction
          icon={<SquarePenIcon />}
          label="New message"
          selected={composing}
          tour="compose"
          {...PLACE}
          onClick={onCompose}
        />
        <SidebarAction
          icon={<SearchIcon />}
          label="Search"
          selected={searching && !composing}
          {...PLACE}
          onClick={onSearch}
        />
        <ScheduledMailButton />
      </div>
      {options.length > 0 && !all ? (
        <div className="flex shrink-0 flex-col px-(--sidebar-content-inset) pt-(--workspace-gap)">
          <MailboxSwitcher
            options={options}
            tabs={tabs}
            selectedId={mailbox}
            onSelect={(id) => onGo(id)}
          />
        </div>
      ) : null}
      <MailPage
        options={options}
        tabs={all ? tabs : tabs.filter((tab) => tab.id === mailbox)}
        all={all}
        onMoveMailbox={onMoveMailbox}
        spaceId={composing ? null : spaceId}
        labelId={labelId}
        onGo={onGo}
        onMailboxSettings={(id) => onOpenSettings("mail", id)}
      />
    </>
  );
}

function MailboxSwitcher({
  options,
  tabs,
  selectedId,
  onSelect,
}: {
  options: MailboxOption[];
  tabs: MailboxTab[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const unread = useInboxUnread(tabs);
  return (
    <SidebarSwitcher
      tour="mailbox"
      selectedId={selectedId}
      onSelect={onSelect}
      items={options.map((option) => ({
        id: option.id,
        label: option.name,
        icon: <AccountPicture account={option.account} className="size-5 rounded-md text-3xs" />,
        detail: option.detail,
        accelerator: option.shortcut,
        dot: (unread[option.id] ?? 0) > 0,
      }))}
    />
  );
}

function MailPage({
  options,
  tabs,
  all,
  spaceId,
  labelId,
  onGo,
  onMoveMailbox,
  onMailboxSettings,
}: {
  options: MailboxOption[];
  /** The mailboxes shown: every one, or the one picked. */
  tabs: MailboxTab[];
  all: boolean;
  spaceId: string | null;
  labelId: string;
  onGo: (spaceId: string, labelId?: string) => void;
  onMoveMailbox: (id: string, target: string, after: boolean) => void;
  onMailboxSettings: (id: string) => void;
}) {
  const addAccount = useAddAccount();

  const addGmail = async () => {
    try {
      const account = await addAccount.mutateAsync();
      if (account) onGo(account.id);
    } catch (err) {
      toast.error("Couldn't add the account", {
        description: err instanceof Error ? err.message : String(err),
      });
    }
  };
  const folders = (tab: MailboxTab, depth?: number) => {
    const showing = tab.id === spaceId;
    if (tab.custom) {
      return (
        <CustomMailboxFolders
          key={tab.id}
          id={tab.id}
          name={tab.custom.name}
          members={tab.members}
          selectedLabelId={showing ? labelId : ""}
          onSelectLabel={(label) => onGo(tab.id, label)}
          depth={depth}
        />
      );
    }
    return (
      <MailboxFolders
        key={tab.id}
        mailboxId={tab.account.id}
        alias={tab.alias?.id}
        name={tabName(tab)}
        selectedLabelId={showing ? labelId : ""}
        onSelectLabel={(label) => onGo(tab.id, label)}
        depth={depth}
      />
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SidebarBody>
        {all ? (
          <div data-tour="mailbox">
            <MailboxGroups
              options={options}
              tabs={tabs}
              spaceId={spaceId}
              onMove={onMoveMailbox}
              onOpen={(id) => onGo(id)}
              onSettings={onMailboxSettings}
            >
              {(tab) => folders(tab, 1)}
            </MailboxGroups>
          </div>
        ) : tabs[0] ? (
          folders(tabs[0])
        ) : (
          <AddMailboxMenu onGmail={() => void addGmail()} onAdded={(a) => onGo(a.id)}>
            <button
              type="button"
              className={`${sidebarRowClassName} px-(--sidebar-row-content-inset) text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground`}
            >
              <PlusIcon className="size-4 shrink-0 text-sidebar-muted-foreground" />
              <span className="truncate">Add mailbox</span>
            </button>
          </AddMailboxMenu>
        )}
      </SidebarBody>
    </div>
  );
}

/**
 * Every mailbox with its folders, one under another, each closing to its row and dragged by it
 * into order (Linear's teams).
 */
function MailboxGroups({
  options,
  tabs,
  spaceId,
  onMove,
  onOpen,
  onSettings,
  children,
}: {
  options: MailboxOption[];
  tabs: MailboxTab[];
  spaceId: string | null;
  onMove: (id: string, target: string, after: boolean) => void;
  onOpen: (id: string) => void;
  onSettings: (id: string) => void;
  children: (tab: MailboxTab) => ReactNode;
}) {
  const badgeStyle = useSidebarLayout().badge;
  const unread = useInboxUnread(tabs);
  const [closed, setClosed] = useState(() => loadList(CLOSED_MAILBOXES_KEY));
  const toggle = (id: string) => {
    const next = closed.includes(id) ? closed.filter((c) => c !== id) : [...closed, id];
    setClosed(next);
    saveList(CLOSED_MAILBOXES_KEY, next);
  };
  const [dragged, setDragged] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null);
  const endDrag = () => {
    setDragged(null);
    setDrop(null);
  };
  return tabs.map((tab, i) => {
    const option = options.find((o) => o.id === tab.id);
    if (!option) return null;
    const open = !closed.includes(tab.id);
    const count = unread[tab.id] ?? 0;
    // Closed, its row stands for the place shown inside it.
    const selected = !open && tab.id === spaceId;
    const dropHere = drop?.id === tab.id ? drop : null;
    return (
      // The whole mailbox, folders too, takes a mailbox dropped on it.
      <div
        key={tab.id}
        className={cn("relative", i > 0 && "mt-3")}
        onDragOver={(e) => {
          if (!dragged) return;
          e.preventDefault();
          if (dragged === tab.id) {
            setDrop(null);
            return;
          }
          const box = e.currentTarget.getBoundingClientRect();
          setDrop({ id: tab.id, after: e.clientY > box.top + box.height / 2 });
        }}
        onDrop={(e) => {
          if (!dragged) return;
          e.preventDefault();
          if (drop) onMove(dragged, drop.id, drop.after);
          endDrag();
        }}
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
        {/* Open, it stays at the top while its folders scroll under it, and covers the gap
            above it there (always empty, or the scroll fade's) so nothing shows over it.
            Over the Mac's glass that surface would be a band: there it scrolls, as in Mail. */}
        <div
          className={cn(
            "z-10 bg-sidebar-surface in-data-window-glass:bg-transparent",
            open &&
              "sticky top-0 before:absolute before:inset-x-0 before:bottom-full before:h-3 before:bg-sidebar-surface in-data-window-glass:static in-data-window-glass:before:hidden",
          )}
        >
          <ContextMenu>
            <ContextMenuTrigger>
              <button
                type="button"
                aria-expanded={open}
                onClick={(e) => {
                  toggle(tab.id);
                  // A click leaves the keys to the mail: kept, the next shortcut would ring this row.
                  if (e.detail > 0) e.currentTarget.blur();
                }}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = "move";
                  e.dataTransfer.setData("text/plain", option.name);
                  setDragged(tab.id);
                }}
                onDragEnd={endDrag}
                className={cn(
                  sidebarRowClassName,
                  // Inside the row, where the next mailbox's cover can't hide it.
                  "px-(--sidebar-row-content-inset) focus-visible:ring-inset",
                  selected
                    ? "bg-sidebar-row-selected text-sidebar-foreground"
                    : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                  dragged === tab.id && "opacity-40",
                )}
              >
                <AccountPicture account={option.account} className="size-4 rounded-sm text-4xs" />
                <span className="min-w-0 truncate">{option.name}</span>
                <ChevronDownIcon
                  className={cn("size-3 shrink-0 transition-transform", open ? "" : "-rotate-90")}
                />
                {open ? null : badgeStyle === "dot" ? (
                  count > 0 ? (
                    <span
                      aria-hidden
                      className="ml-auto size-1.5 shrink-0 rounded-full bg-primary"
                    />
                  ) : null
                ) : (
                  <SidebarBadge count={count} />
                )}
              </button>
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuItem onClick={() => inNewWindow(() => onOpen(tab.id))}>
                Open in New Window
              </ContextMenuItem>
              <ContextMenuSeparator />
              <ContextMenuItem onClick={() => onSettings(tab.id)}>
                Mailbox Settings…
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        </div>
        <SidebarCollapse open={open}>{children(tab)}</SidebarCollapse>
      </div>
    );
  });
}
