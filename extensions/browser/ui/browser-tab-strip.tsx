import { useState, type ReactNode } from "react";
import {
  ArrowUpLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  LayersIcon,
  ChevronsLeftRightIcon,
  ChevronsRightLeftIcon,
  Maximize2Icon,
  MessageSquareIcon,
  Minimize2Icon,
  ArrowUpRightIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { BrowserTabIcon } from "./browser-tab-icon";
import {
  giveToChat,
  newTab,
  panelTabs,
  reorderTabs,
  selectTab,
  useBrowser,
  type BrowserTab,
} from "./store";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { Button, IconButton } from "@otter/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@otter/ui/components/context-menu";
import { cn } from "@otter/ui/lib/utils";

import { AgentIcon } from "@otter/otter-web/extension-kit/shell/agent-icon";
import { ShortcutText } from "@otter/otter-web/extension-kit/keybindings/store";
import { PanelTab } from "@otter/otter-web/extension-kit/shell/panel-tab";
import { PanelControlSlot } from "@otter/otter-web/extension-kit/shell/top-bar";
import { usePanelTabDrag } from "@otter/otter-web/extension-kit/shell/use-panel-tab-drag";
import { takeBack, tabTitle } from "./tab-actions";
import { TabMenuItems } from "./tab-menu";
import { useTabFocus } from "./use-tab-focus";

export type FullView = {
  home: { title: string; icon: ReactNode };
  /** The home tab is the one shown. */
  homeShown: boolean;
  onShowHome: () => void;
  /** A page's tab picked: the browser is shown. */
  onShowPage: () => void;
  canSplit: boolean;
  /** Room for the window's own controls, over the strip's start. */
  leading: ReactNode;
};

/** The chat in the agent panel: its pages show after yours, as its own group. */
export type AgentChat = { chatId: string; title: string; onOpen: () => void };

export function BrowserTabStrip({
  full,
  onClose,
  onFullView,
  controlSlot,
  visible = true,
  agentChat,
  onOpenInBrowser,
}: {
  full: FullView | null;
  onClose: (id: string) => void;
  onFullView: (full: boolean) => void;
  controlSlot: boolean;
  visible?: boolean;
  agentChat?: AgentChat | null;
  /** The Browser module, where these tabs show across the window with their sidebar. */
  onOpenInBrowser?: () => void;
}) {
  const all = useBrowser((s) => s.tabs);
  const tabs = panelTabs(all);
  const agentTabs = agentChat ? all.filter((t) => t.chatId === agentChat.chatId) : [];
  const activeId = useBrowser((s) => s.activeId);
  const { ref, draggingId, handlers } = usePanelTabDrag(reorderTabs);
  const focusTab = useTabFocus(visible);
  const show = (id: string) => {
    selectTab(id);
    full?.onShowPage();
    focusTab(id, ref);
  };
  const addPage = () => {
    newTab();
    full?.onShowPage();
  };
  const canToggleFull = !full || full.canSplit;
  const fullLabel = full ? "Exit full view" : "Enter full view";
  const fullIcon = full ? <Minimize2Icon /> : <Maximize2Icon />;
  const toggleFull = (id: string) => {
    show(id);
    onFullView(!full);
  };
  const renderTab = (tab: BrowserTab) => {
    const title = tabTitle(tab);
    const close = () => onClose(tab.id);
    return (
      <ContextMenu key={tab.id}>
        <ContextMenuTrigger>
          <PanelTab
            id={tab.id}
            title={title}
            tooltip={tab.url ? `${title}\n${tab.url}` : title}
            selected={tab.id === activeId && !full?.homeShown}
            dragging={draggingId === tab.id}
            onSelect={() => show(tab.id)}
            onDoubleClick={canToggleFull ? () => toggleFull(tab.id) : undefined}
            onClose={close}
            icon={<BrowserTabIcon tab={tab} />}
            className={cn(tab.chatId && tab.working && "ring-1 ring-inset ring-primary/60")}
          />
        </ContextMenuTrigger>
        <ContextMenuContent className="min-w-52">
          {tab.chatId ? (
            <ContextMenuItem icon={<MessageSquareIcon />} onClick={agentChat?.onOpen}>
              Open chat
            </ContextMenuItem>
          ) : (
            <>
              {agentChat ? (
                <ContextMenuItem
                  icon={<AgentIcon />}
                  onClick={() => giveToChat(tab.id, agentChat.chatId)}
                >
                  Give to {agentChat.title}
                </ContextMenuItem>
              ) : (
                <ContextMenuItem icon={<PlusIcon />} onClick={newTab}>
                  New tab
                </ContextMenuItem>
              )}
              <ContextMenuSeparator />
            </>
          )}
          {canToggleFull ? (
            <ContextMenuItem icon={fullIcon} onClick={() => toggleFull(tab.id)}>
              {fullLabel}
            </ContextMenuItem>
          ) : null}
          <TabMenuItems tab={tab} onShow={show} onClose={close} />
        </ContextMenuContent>
      </ContextMenu>
    );
  };

  return (
    <div
      className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-workspace px-3"
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        const target = event.target;
        if (!(target instanceof HTMLElement) || target.role !== "tab") return;
        event.preventDefault();
        const tabs = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'),
        ).filter((tab) => tab.offsetWidth);
        const step = event.key === "ArrowRight" ? 1 : -1;
        tabs.at((tabs.indexOf(target) + step) % tabs.length)?.focus();
      }}
    >
      {full ? (
        <>
          {full.leading}
          <PanelTab
            id="home"
            title={full.home.title}
            icon={full.home.icon}
            selected={full.homeShown}
            closable={false}
            onSelect={full.onShowHome}
            onClose={full.onShowHome}
            className="no-drag min-w-0 shrink-0"
          />
        </>
      ) : null}
      <div className="@container/pages flex min-w-0 flex-1 items-center gap-1">
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                size="sm"
                variant="ghost-muted"
                aria-label="Open pages"
                className={cn(
                  "no-drag min-w-0 gap-1.5 rounded-pill px-2 data-popup-open:control-pressed @min-[12rem]/pages:hidden",
                  !full?.homeShown && "bg-row-highlight text-foreground hover:bg-row-highlight",
                )}
              />
            }
          >
            <LayersIcon />
            {tabs.length + agentTabs.length}
            <ChevronDownIcon className="size-3.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-64">
            {[...tabs, ...agentTabs].map((tab) => (
              <DropdownMenuItem
                key={tab.id}
                icon={<BrowserTabIcon tab={tab} />}
                title={tab.url}
                onClick={() => show(tab.id)}
              >
                <span className="flex items-center gap-2">
                  {tab.chatId ? <AgentIcon className="size-3.5" /> : null}
                  <span className="min-w-0 flex-1 truncate">{tabTitle(tab)}</span>
                  {!full?.homeShown && tab.id === activeId ? <CheckIcon /> : null}
                </span>
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem icon={<PlusIcon />} onClick={addPage}>
              New tab
            </DropdownMenuItem>
            {canToggleFull && activeId ? (
              <DropdownMenuItem icon={fullIcon} onClick={() => toggleFull(activeId)}>
                {fullLabel}
              </DropdownMenuItem>
            ) : null}
            {activeId && !full?.homeShown ? (
              <DropdownMenuItem icon={<XIcon />} onClick={() => onClose(activeId)}>
                Close tab
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
        <div className="hidden @min-[12rem]/pages:contents">
          <div
            role="tablist"
            ref={ref}
            aria-label="Open pages"
            className="no-drag scroll-fade-x relative flex min-w-0 shrink items-center gap-1 overflow-x-auto [scrollbar-width:none]"
            {...handlers}
          >
            {tabs.map(renderTab)}
            {agentChat && agentTabs.length > 0 ? (
              <AgentGroup
                key={agentChat.chatId}
                chat={agentChat}
                tabs={agentTabs}
                activeId={full?.homeShown ? null : activeId}
                onClose={onClose}
                renderTab={renderTab}
              />
            ) : null}
          </div>
          <HintTooltip
            label="New tab"
            hint={<ShortcutText command="browser.newTab" />}
            side="bottom"
          >
            <IconButton label="New tab" className="no-drag" onClick={addPage}>
              <PlusIcon className="size-4" />
            </IconButton>
          </HintTooltip>
        </div>
      </div>
      {onOpenInBrowser ? (
        <HintTooltip label="Open in Browser" side="bottom">
          <IconButton label="Open in Browser" className="no-drag" onClick={onOpenInBrowser}>
            <ArrowUpRightIcon className="size-4" />
          </IconButton>
        </HintTooltip>
      ) : null}
      {controlSlot ? <PanelControlSlot /> : null}
    </div>
  );
}

/**
 * A chat's pages, Chrome's tab group: its chip names the chat and folds the group away (the
 * page shown stays out), and a line under the group's tabs holds them together.
 */
function AgentGroup({
  chat,
  tabs,
  activeId,
  onClose,
  renderTab,
}: {
  chat: AgentChat;
  tabs: BrowserTab[];
  activeId: string | null;
  onClose: (id: string) => void;
  renderTab: (tab: BrowserTab) => ReactNode;
}) {
  const [folded, setFolded] = useState(false);
  const shown = folded ? tabs.filter((t) => t.id === activeId) : tabs;
  const working = tabs.some((t) => t.working);
  return (
    <div
      role="group"
      aria-label={`${chat.title}'s pages`}
      className="relative ml-1 flex shrink-0 items-center gap-1 pb-0.5 after:pointer-events-none after:absolute after:inset-x-1 after:bottom-0 after:h-0.5 after:rounded-full after:bg-foreground/25"
    >
      <ContextMenu>
        <ContextMenuTrigger>
          <HintTooltip
            label={folded ? `Show ${chat.title}'s pages` : `Fold ${chat.title}'s pages`}
            side="bottom"
          >
            <Button
              size="sm"
              variant="ghost"
              aria-expanded={!folded}
              onClick={() => setFolded(!folded)}
              className="max-w-40 rounded-pill bg-accent-surface px-2 font-medium hover:bg-row-highlight"
            >
              <AgentIcon className={cn("size-3.5 shrink-0", working && "animate-pulse")} />
              <span className="min-w-0 truncate">{chat.title}</span>
              {folded ? <span className="tabular-nums opacity-70">{tabs.length}</span> : null}
              <ChevronDownIcon
                className={cn("size-3 text-muted-foreground", folded && "-rotate-90")}
              />
            </Button>
          </HintTooltip>
        </ContextMenuTrigger>
        <ContextMenuContent className="min-w-52">
          <ContextMenuItem icon={<MessageSquareIcon />} onClick={chat.onOpen}>
            Open chat
          </ContextMenuItem>
          <ContextMenuItem
            icon={folded ? <ChevronsLeftRightIcon /> : <ChevronsRightLeftIcon />}
            onClick={() => setFolded(!folded)}
          >
            {folded ? "Show pages" : "Fold pages"}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem icon={<ArrowUpLeftIcon />} onClick={() => tabs.forEach(takeBack)}>
            Move pages to your tabs
          </ContextMenuItem>
          <ContextMenuItem icon={<XIcon />} onClick={() => tabs.forEach((tab) => onClose(tab.id))}>
            Close pages
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {shown.map(renderTab)}
    </div>
  );
}
