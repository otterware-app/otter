import { useMemo, useState, useSyncExternalStore } from "react";
import { ChevronDownIcon, ChevronRightIcon, PlusIcon } from "lucide-react";
import {
  newTab,
  pinnedBrowserTabs,
  selectTab,
  unpinnedBrowserTabs,
  useBrowser,
  type BrowserTab,
} from "./store";
import { SidebarBody, SidebarRow, SidebarSection } from "@otter/ui/components/sidebar";
import { HintTooltip } from "@otter/ui/components/tooltip";

import type { WorkspaceProps } from "@otter/otter-web/extension-kit/extensions/types";
import { ShortcutText } from "@otter/otter-web/extension-kit/keybindings/store";
import { Bookmarks } from "./bookmark-controls";
import { uiHost } from "./host";
import { SidebarDrag, TabDropZone } from "./sidebar-drag";
import { SidebarTabs } from "./sidebar-tabs";
import { closeBrowserTab } from "./tab-actions";

export function BrowserSidebar({ item, go }: WorkspaceProps) {
  const tabs = useBrowser((s) => s.tabs);
  const activeId = useBrowser((s) => s.activeId);
  const pinned = pinnedBrowserTabs(tabs);
  const unpinned = unpinnedBrowserTabs(tabs);
  const { subscribeChats, getChats } = uiHost();
  const chats = useSyncExternalStore(subscribeChats, getChats);
  const titles = useMemo(() => new Map(chats.map((chat) => [chat.id, chat.title])), [chats]);
  const agentPages = new Map<string, BrowserTab[]>();
  for (const tab of tabs) {
    if (!tab.chatId) continue;
    const pages = agentPages.get(tab.chatId) ?? [];
    pages.push(tab);
    agentPages.set(tab.chatId, pages);
  }
  const selectedId = item ?? activeId;

  const show = (id: string) => {
    selectTab(id);
    go({ location: "tab", item: id });
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <SidebarDrag>
        <SidebarBody>
          <TabDropZone id="pins">
            {pinned.length > 0 ? (
              <SidebarTabs tabs={pinned} selectedId={selectedId} onShow={show} />
            ) : null}
          </TabDropZone>
          <Bookmarks active={tabs.find((tab) => tab.id === selectedId)} show={show} />
          {agentPages.size > 0 ? (
            <SidebarSection title="Agent pages" defaultOpen={false}>
              {Array.from(agentPages, ([chatId, pages]) => (
                <ChatPages
                  key={chatId}
                  title={titles.get(chatId) || "Agent chat"}
                  pages={pages}
                  selectedId={selectedId}
                  onShow={show}
                />
              ))}
            </SidebarSection>
          ) : null}
          <TabDropZone id="tabs" className="relative mt-3 border-t border-border/70 pt-2">
            <HintTooltip
              label="New tab"
              hint={<ShortcutText command="browser.newTab" />}
              side="right"
            >
              <SidebarRow
                icon={<PlusIcon />}
                title="New tab"
                onClick={() => go({ location: "tab", item: newTab() })}
              />
            </HintTooltip>
            {unpinned.length >= 2 ? (
              <HintTooltip label="Close all tabs (pinned stay)">
                <button
                  type="button"
                  onClick={() => unpinned.forEach(closeBrowserTab)}
                  className="absolute top-2.5 right-1 h-6 rounded-md px-1.5 text-xs font-medium text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
                >
                  Clear
                </button>
              </HintTooltip>
            ) : null}
          </TabDropZone>
          {unpinned.length ? (
            <SidebarTabs tabs={unpinned} selectedId={selectedId} onShow={show} />
          ) : null}
        </SidebarBody>
      </SidebarDrag>
    </div>
  );
}

function ChatPages({
  title,
  pages,
  selectedId,
  onShow,
}: {
  title: string;
  pages: BrowserTab[];
  selectedId: string | null;
  onShow: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const working = pages.some((page) => page.working);
  return (
    <>
      <HintTooltip label={title} side="right">
        <SidebarRow
          icon={open ? <ChevronDownIcon /> : <ChevronRightIcon />}
          title={title}
          badge={pages.length}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className={working ? "text-primary" : undefined}
        />
      </HintTooltip>
      {open ? <SidebarTabs tabs={pages} selectedId={selectedId} onShow={onShow} /> : null}
    </>
  );
}
