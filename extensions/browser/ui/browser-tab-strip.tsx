import { useState, type ReactNode } from "react";
import {
  ArrowUpLeftIcon,
  ChevronRightIcon,
  ChevronsLeftRightIcon,
  ChevronsRightLeftIcon,
  Maximize2Icon,
  MessageSquareIcon,
  Minimize2Icon,
  PanelLeftOpenIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { BrowserTabIcon } from "./browser-view";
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
import { IconButton } from "@otter/ui/components/button";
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

/**
 * Full view (ChatGPT's): the browser's pages and what they opened beside (Mail, Calendar…) are
 * tabs of one strip, shown one at a time across the window; the chevron restores split view.
 */
export type FullView = {
  home: { title: string; icon: ReactNode };
  /** The home tab is the one shown. */
  homeShown: boolean;
  onShowHome: () => void;
  /** A page's tab picked: the browser is shown. */
  onShowPage: () => void;
  onExit: () => void;
  /** Room for the window's own controls, over the strip's start. */
  leading: ReactNode;
};

/** The chat in the small agent window: its pages show after yours, as its own group. */
export type AgentChat = { chatId: string; title: string; onOpen: () => void };

/** The pages' tabs, with full view's home tab before them and its toggle after. */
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
          <TabMenuItems tab={tab} onShow={show} onClose={close} />
        </ContextMenuContent>
      </ContextMenu>
    );
  };

  return (
    <div className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-1 px-3">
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
            className="no-drag shrink-0"
          />
          <HintTooltip label="Restore split view" side="bottom">
            <IconButton
              label="Restore split view"
              size="icon"
              className="no-drag shrink-0"
              onClick={full.onExit}
            >
              <ChevronRightIcon className="size-4" />
            </IconButton>
          </HintTooltip>
        </>
      ) : null}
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
      <HintTooltip label="New tab" hint={<ShortcutText command="browser.newTab" />} side="bottom">
        <IconButton
          label="New tab"
          size="icon"
          className="shrink-0"
          onClick={() => {
            newTab();
            full?.onShowPage();
          }}
        >
          <PlusIcon className="size-4" />
        </IconButton>
      </HintTooltip>
      <span className="min-w-0 flex-1" />
      {onOpenInBrowser ? (
        <HintTooltip label="Open in Browser module" side="bottom">
          <IconButton
            label="Open in Browser module"
            size="icon"
            className="no-drag shrink-0"
            onClick={onOpenInBrowser}
          >
            <PanelLeftOpenIcon className="size-4" />
          </IconButton>
        </HintTooltip>
      ) : null}
      <HintTooltip
        label={full ? "Exit full view" : "Enter full view"}
        hint={<ShortcutText command="browser.fullView" />}
        side="bottom"
      >
        <IconButton
          label={full ? "Exit full view" : "Enter full view"}
          size="icon"
          className="no-drag shrink-0"
          onClick={() => onFullView(!full)}
        >
          {full ? <Minimize2Icon className="size-4" /> : <Maximize2Icon className="size-4" />}
        </IconButton>
      </HintTooltip>
      {/* The pinned panel toggles (home view) sit here, over the rightmost panel. */}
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
      className="relative ml-1 flex shrink-0 items-center gap-1 pb-0.5 after:pointer-events-none after:absolute after:inset-x-1 after:bottom-0 after:h-0.5 after:rounded-full after:bg-primary/70"
    >
      <ContextMenu>
        <ContextMenuTrigger>
          <HintTooltip
            label={folded ? `Show ${chat.title}'s pages` : `Fold ${chat.title}'s pages`}
            side="bottom"
          >
            <button
              type="button"
              aria-expanded={!folded}
              onClick={() => setFolded(!folded)}
              className="flex h-6 max-w-40 shrink-0 cursor-pointer items-center gap-1.5 rounded-md bg-primary/15 px-2 text-xs font-medium text-primary outline-none hover:bg-primary/25 focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              <AgentIcon className={cn("size-3.5 shrink-0", working && "animate-pulse")} />
              <span className="min-w-0 truncate">{chat.title}</span>
              {folded ? <span className="tabular-nums opacity-70">{tabs.length}</span> : null}
            </button>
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
