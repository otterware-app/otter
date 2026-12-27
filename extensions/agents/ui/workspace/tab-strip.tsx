import { type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { PlusIcon } from "lucide-react";
import { chatPage, useBrowser } from "@otter/extension-browser/ui/store";
import { hostOf } from "@otter/client/web-address";
import { features } from "@otter/otter-web/extension-kit/features";
import { reorderChatTabs, showChatTab, type ChatTab } from "../../client/chat-store.ts";
import { AgentBrowserTabIcon } from "../browser/agent-browser";
import { TAB_ICONS } from "../chat-context-panel";
import { PanelTab } from "@otter/otter-web/extension-kit/shell/panel-tab";
import { usePanelTabDrag } from "@otter/otter-web/extension-kit/shell/use-panel-tab-drag";
import { ShortcutText } from "@otter/otter-web/extension-kit/keybindings/store";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { IconButton } from "@otter/ui/components/button";
import { LIVE_TAB, type LiveTab } from "./use-workspace-tabs";

export function TabStrip({
  chatId,
  tabs,
  shownId,
  live,
  onClose,
  newPage,
  children,
}: {
  chatId: string;
  tabs: ChatTab[];
  shownId?: string;
  live: LiveTab | null;
  onClose: (tab: ChatTab) => void;
  newPage: () => void;
  children?: ReactNode;
}) {
  const pageTabs = useBrowser(useShallow((s) => s.tabs.filter((t) => t.chatId === chatId)));
  const {
    ref: stripRef,
    draggingId,
    handlers,
  } = usePanelTabDrag((order) => reorderChatTabs(chatId, order));

  return (
    <div className="drag-region order-first flex h-(--workspace-topbar-height) shrink-0 items-center gap-workspace px-3">
      <div
        role="tablist"
        ref={stripRef}
        aria-label="What this chat opened"
        className="no-drag scroll-fade-x relative flex min-w-0 shrink items-center gap-1 overflow-x-auto [scrollbar-width:none]"
        {...handlers}
      >
        {live ? (
          <PanelTab
            id={LIVE_TAB}
            title={live.page ? hostOf(live.page) : "Browser"}
            tooltip={`${live.agentName}'s browser, on the OpenClaw gateway${live.page ? `\n${live.page}` : ""}`}
            selected={live.shown}
            onSelect={() => showChatTab(chatId, LIVE_TAB)}
            onClose={live.close}
            icon={<AgentBrowserTabIcon page={live.page} />}
          />
        ) : null}
        {tabs.map((tab) => {
          const Icon = TAB_ICONS[tab.ref.kind];
          const page = tab.ref.kind === "page" ? chatPage(pageTabs, chatId, tab.id) : undefined;
          const title = page?.title || tab.title;
          return (
            <PanelTab
              key={tab.id}
              id={tab.id}
              title={title}
              tooltip={tab.ref.kind === "page" ? `${title}\n${page?.url || tab.ref.url}` : title}
              selected={tab.id === shownId}
              dragging={draggingId === tab.id}
              onSelect={() => showChatTab(chatId, tab.id)}
              onClose={() => onClose(tab)}
              icon={<Icon className="size-3.5" />}
            />
          );
        })}
      </div>
      {features.browser ? (
        <HintTooltip label="New tab" hint={<ShortcutText command="browser.newTab" />} side="bottom">
          <IconButton label="New tab" className="no-drag" onClick={newPage}>
            <PlusIcon />
          </IconButton>
        </HintTooltip>
      ) : null}
      <span className="min-w-0 flex-1" />
      {children}
    </div>
  );
}
