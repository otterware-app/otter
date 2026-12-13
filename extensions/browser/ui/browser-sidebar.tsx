import { useState } from "react";
import { PlusIcon, SearchIcon, XIcon } from "lucide-react";
import {
  newTab,
  pinnedBrowserTabs,
  selectTab,
  unpinnedBrowserTabs,
  useBrowser,
  type BrowserTab,
} from "./store";
import { Input } from "@otter/ui/components/input";
import { SidebarAction, SidebarBody, SidebarSection } from "@otter/ui/components/sidebar";
import { HintTooltip } from "@otter/ui/components/tooltip";

import type { WorkspaceProps } from "@otter/otter-web/extension-kit/extensions/types";
import { ShortcutText } from "@otter/otter-web/extension-kit/keybindings/store";
import { SidebarTabs } from "./sidebar-tabs";
import { closeBrowserTab } from "./tab-actions";

const FILTER_FROM = 6;

export function BrowserSidebar({ item, go }: WorkspaceProps) {
  const tabs = useBrowser((s) => s.tabs);
  const activeId = useBrowser((s) => s.activeId);
  const [filter, setFilter] = useState("");
  const pinned = pinnedBrowserTabs(tabs);
  const unpinned = unpinnedBrowserTabs(tabs);
  const agentPages = tabs.filter((t) => t.chatId);
  const filterShown = pinned.length + unpinned.length >= FILTER_FROM;
  if (!filterShown && filter) setFilter("");
  const query = filter.trim().toLowerCase();
  const matches = (tab: BrowserTab) =>
    !query || tab.title.toLowerCase().includes(query) || tab.url.toLowerCase().includes(query);
  const selectedId = item ?? activeId;

  const show = (id: string) => {
    selectTab(id);
    go({ location: "tab", item: id });
  };

  const shownPinned = pinned.filter(matches);
  const shownUnpinned = unpinned.filter(matches);
  const shownAgent = agentPages.filter(matches);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col pt-(--sidebar-content-inset)">
        <HintTooltip label="New tab" hint={<ShortcutText command="browser.newTab" />} side="right">
          <SidebarAction
            icon={<PlusIcon />}
            label="New tab"
            onClick={() => go({ location: "tab", item: newTab() })}
          />
        </HintTooltip>
      </div>
      {filterShown ? (
        <div className="relative shrink-0 px-(--sidebar-content-inset) pt-3">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-[calc(var(--sidebar-content-inset)+0.625rem)] mt-1.5 size-3.5 -translate-y-1/2 text-sidebar-muted-foreground" />
          <Input
            value={filter}
            placeholder="Filter tabs"
            aria-label="Filter tabs"
            className="h-7 pr-7 pl-8 text-body"
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Escape" || !filter) return;
              e.preventDefault();
              setFilter("");
            }}
          />
          {filter ? (
            <button
              type="button"
              aria-label="Clear filter"
              className="absolute top-1/2 right-[calc(var(--sidebar-content-inset)+0.375rem)] mt-1.5 flex size-5 -translate-y-1/2 items-center justify-center rounded text-sidebar-muted-foreground hover:text-sidebar-foreground"
              onClick={() => setFilter("")}
            >
              <XIcon className="size-3.5" />
            </button>
          ) : null}
        </div>
      ) : null}
      <SidebarBody>
        {shownPinned.length > 0 ? (
          <SidebarSection title="Pinned">
            <SidebarTabs
              tabs={shownPinned}
              selectedId={selectedId}
              onShow={show}
              sortable={!query}
            />
          </SidebarSection>
        ) : null}
        <SidebarSection
          title="Tabs"
          action={
            unpinned.length >= 2 ? (
              <HintTooltip label="Close all tabs (pinned stay)">
                <button
                  type="button"
                  onClick={() => unpinned.forEach(closeBrowserTab)}
                  className="flex h-6 items-center rounded-md px-1.5 text-xs font-medium text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
                >
                  Clear
                </button>
              </HintTooltip>
            ) : null
          }
        >
          {shownUnpinned.length === 0 ? (
            <p className="px-(--sidebar-row-content-inset) py-1 text-body text-sidebar-muted-foreground">
              {query ? "No tabs match." : "No open tabs."}
            </p>
          ) : (
            <SidebarTabs
              tabs={shownUnpinned}
              selectedId={selectedId}
              onShow={show}
              sortable={!query}
            />
          )}
        </SidebarSection>
        {shownAgent.length > 0 ? (
          <SidebarSection title="Agent pages">
            <SidebarTabs tabs={shownAgent} selectedId={selectedId} onShow={show} sortable={false} />
          </SidebarSection>
        ) : null}
      </SidebarBody>
    </div>
  );
}
