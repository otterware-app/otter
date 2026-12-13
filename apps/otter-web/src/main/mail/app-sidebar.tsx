import { memo, useState, type ReactNode } from "react";
import { ChevronDownIcon, PlusIcon, SearchIcon, SettingsIcon, SquarePenIcon } from "lucide-react";
import { useLab } from "@otter/client/flags";

import { BrowserSidebar } from "../browser/browser-sidebar";
import { CalendarSidebar } from "../calendar/calendar-sidebar";
import type { WorkspaceProps } from "../extensions/types";
import type { Workspace } from "../extensions/workspaces";
import { useEnabledAppModules } from "../modules/registry";
import type { CalendarMode } from "../calendar/dates";
import { MODE_JUMP_COMMANDS } from "../keybindings/commands";
import { shortcutText } from "../keybindings/keys";
import { ShortcutText } from "../keybindings/store";
import { UpdateButton } from "../updates";
import { UsageCard } from "../usage-card";
import { AccountPicture } from "./account-picture";
import { CustomMailboxFolders, MailboxFolders } from "./accounts-sidebar";
import { AddMailboxMenu } from "./add-mailbox";
import { AgentSidebar } from "../agent/sidebar/agent-sidebar";
import { useChats } from "@otter/client/agents/chat-store";
import { useAddAccount } from "@otter/client/mail/hooks";
import { ScheduledMailButton } from "./mail-schedule";
import { useSidebarLayout } from "./sidebar-layout";
import {
  SidebarCollapse,
  SidebarAction,
  sidebarRowClassName,
  SidebarBody,
  SidebarRail,
  SidebarRailButton,
  SidebarSwitcher,
  SidebarBadge,
} from "@otter/ui/components/sidebar";
import type { AppMode } from "./spaces";
import { SignInCards, SyncButton } from "./sync-health";
import { toast } from "@otter/ui/components/toast";
import { useInboxUnread, useMailboxOptions, type MailboxOption } from "./top-bar";
import type { MailAccount } from "@otter/client/mail/types";
import { tabName, type MailboxTab } from "../mailboxes";
import { inNewWindow } from "../new-window-click";
import { PLACE } from "../place-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@otter/ui/components/context-menu";
import { cn } from "@otter/ui/lib/utils";
import type { SettingsPane } from "../app-api";

function AppSidebarView({
  accounts,
  tabs,
  mode,
  spaceId,
  labelId,
  workspace,
  browser,
  composing,
  searching,
  onGo,
  onMoveMailbox,
  onSelectChat,
  onNewChat,
  onCompose,
  onSearch,
  onOpenSettings,
}: {
  accounts: MailAccount[];
  tabs: MailboxTab[];
  mode: AppMode;
  spaceId: string | null;
  labelId: string;
  workspace: (WorkspaceProps & { workspace: Workspace }) | null;
  /** Where the Browser module is, while it's shown. */
  browser: WorkspaceProps | null;
  composing: boolean;
  searching: boolean;
  onGo: (spaceId: string, labelId?: string) => void;
  /** Puts mailbox `id` before or after `target`. */
  onMoveMailbox: (id: string, target: string, after: boolean) => void;
  onSelectChat: (chatId: string) => void;
  onNewChat: () => void;
  onCompose: () => void;
  onSearch: () => void;
  onOpenSettings: (pane?: SettingsPane, item?: string) => void;
}) {
  const options = useMailboxOptions(tabs);
  const all = useSidebarLayout().mailboxes === "all" && options.length > 1;
  const isMailbox = (id: string | null) => options.some((option) => option.id === id);
  const [lastMailbox, setLastMailbox] = useState<string | null>(null);
  if (isMailbox(spaceId) && spaceId !== lastMailbox) setLastMailbox(spaceId);
  const mailbox = isMailbox(spaceId)
    ? spaceId
    : isMailbox(lastMailbox)
      ? lastMailbox
      : (options[0]?.id ?? null);
  const spaceTab = tabs.find((tab) => tab.id === spaceId);
  const healthIds = spaceTab
    ? spaceTab.custom
      ? [...new Set(spaceTab.members.map((m) => m.account.id))]
      : [spaceTab.account.id]
    : accounts.map((a) => a.id);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {workspace && !composing ? (
        <workspace.workspace.Sidebar
          location={workspace.location}
          item={workspace.item}
          go={workspace.go}
        />
      ) : browser && !composing ? (
        <BrowserSidebar location={browser.location} item={browser.item} go={browser.go} />
      ) : mode === "calendar" ? (
        <CalendarSidebar mode={labelId as CalendarMode} />
      ) : mode === "agent" ? (
        <AgentSidebar chatId={labelId} onSelect={onSelectChat} onNewChat={onNewChat} />
      ) : (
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
            <div className="flex shrink-0 flex-col px-(--sidebar-content-inset) pt-3">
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
      )}
      <SignInCards accountIds={healthIds} />
      <UsageCard />
      {mode === "mail" ? (
        <div className="flex shrink-0 items-center gap-0.5 px-(--sidebar-content-inset) pb-(--sidebar-content-inset)">
          <SyncButton accountIds={healthIds} />
        </div>
      ) : null}
    </div>
  );
}

/** The modules down the window's left edge, with an update and Settings at its foot. */
export function ModuleRail({
  mode,
  accounts,
  settingsOpen,
  onMode,
  onOpenSettings,
}: {
  mode: AppMode;
  accounts: MailAccount[];
  settingsOpen: boolean;
  onMode: (mode: AppMode) => void;
  onOpenSettings: () => void;
}) {
  const unread = Object.values(
    useInboxUnread(accounts.map((account) => ({ id: account.id, account }))),
  ).some((n) => n > 0);
  const agentDot = useChats((s): boolean | "attention" =>
    s.approvals.length > 0 || s.questions.length > 0 ? "attention" : s.unseen.size > 0,
  );
  const dots: Partial<Record<AppMode, boolean | "attention">> = { mail: unread, agent: agentDot };
  const modules = useEnabledAppModules();
  const compact = useLab("sidebar:compact-rail");
  const [order, setOrder] = useState(loadModeOrder);
  const sorted = orderModes(modules, order);
  const move = (id: string, target: string, after: boolean) => {
    const shown = sorted.map((m) => m.mode as string).filter((m) => m !== id);
    shown.splice(shown.indexOf(target) + (after ? 1 : 0), 0, id);
    // A module hidden now (turned off) keeps its saved place.
    const next = [...shown, ...order.filter((m) => !shown.includes(m))];
    setOrder(next);
    saveModeOrder(next);
  };
  return (
    <SidebarRail
      tour="modes"
      className={cn(
        "relative flex-1 pb-(--sidebar-content-inset) after:pointer-events-none after:absolute after:top-0 after:right-0 after:bottom-(--sidebar-content-inset) after:w-px after:bg-sidebar-line",
        compact && "gap-0.5 [&_button]:size-8 [&_button]:rounded-lg [&>div]:gap-0.5",
      )}
      itemProps={PLACE}
      selectedId={settingsOpen ? null : mode}
      onSelect={(id) => onMode(id as AppMode)}
      onMove={move}
      items={sorted.map((m, i) => ({
        id: m.mode,
        label: m.manifest.title,
        icon: <m.Icon selected={!settingsOpen && m.mode === mode} />,
        hint:
          i < MODE_JUMP_COMMANDS.length ? (
            <ShortcutText command={MODE_JUMP_COMMANDS[i]} />
          ) : undefined,
        dot: dots[m.mode] ?? false,
      }))}
      footer={
        <>
          <UpdateButton />
          <SidebarRailButton
            label="Settings"
            hint={shortcutText("mod+,")}
            icon={<SettingsIcon />}
            selected={settingsOpen}
            onClick={onOpenSettings}
            {...PLACE}
          />
        </>
      }
    />
  );
}

/** This computer's order of the rail's modes (`AppModule.mode`); not synced. */
const MODE_ORDER_KEY = "otter:mode-order";
/** Mailboxes closed in the sidebar on this computer; not synced. */
const CLOSED_MAILBOXES_KEY = "otter:closed-mailboxes";

function loadList(key: string): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(saved) ? saved.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function saveList(key: string, list: string[]): void {
  try {
    localStorage.setItem(key, JSON.stringify(list));
  } catch {
    // Unsaved, it lasts until reload.
  }
}

export const loadModeOrder = () => loadList(MODE_ORDER_KEY);

/** The rail's order: modes not yet ordered (new ones) keep their place after the ordered ones. */
export function orderModes<T extends { mode: string }>(modes: readonly T[], order: string[]): T[] {
  const rank = (mode: string) => {
    const at = order.indexOf(mode);
    return at < 0 ? order.length : at;
  };
  return modes
    .map((m, i) => ({ m, i }))
    .sort((a, b) => rank(a.m.mode) - rank(b.m.mode) || a.i - b.i)
    .map(({ m }) => m);
}
const saveModeOrder = (order: string[]) => saveList(MODE_ORDER_KEY, order);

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
    console.log("[AppSidebar:addAccount]");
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

/** Memoized: the home view re-renders on every pane toggle, which this skips. */
export const AppSidebar = memo(AppSidebarView);
