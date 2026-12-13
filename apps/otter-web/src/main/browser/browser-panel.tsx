import { useLayoutEffect, useRef, type MutableRefObject } from "react";
import { useShallow } from "zustand/react/shallow";
import { PageSlot } from "@otter/browser/ui/page-host";
import { panelTabs, selectTab, useBrowser } from "@otter/browser/ui/store";
import { useHandlers } from "@otter/client/use-latest";
import { BrowserTabStrip, type AgentChat, type FullView } from "./browser-tab-strip";
import { closePanelTab, registerPanelClose } from "./tab-actions";
import { TabSwitcher } from "./tab-switcher";
import { HOME, stripIds } from "./tab-switching";
import { useTabSwitcher } from "./use-tab-switcher";

export function BrowserPanel({
  visible,
  closeTabRef,
  onClosePanel,
  controlSlot,
  full,
  onFullView,
  agentChat,
  onOpenInBrowser,
}: {
  visible: boolean;
  closeTabRef: MutableRefObject<(() => boolean) | null>;
  onClosePanel: () => void;
  controlSlot: boolean;
  full: FullView | null;
  onFullView: (full: boolean) => void;
  agentChat?: AgentChat | null;
  onOpenInBrowser?: () => void;
}) {
  const chatId = agentChat?.chatId;
  const homeShown = full?.homeShown;
  const activeId = useBrowser((s) => s.activeId);
  const open = useBrowser(useShallow((s) => stripIds(s.tabs, chatId, Boolean(full))));
  const recent = useRef<string[]>([]);
  useLayoutEffect(() => {
    if (!visible) return;
    if (activeId && !open.includes(activeId)) {
      // The chat that owns this page is no longer in the panel.
      const mine = panelTabs(useBrowser.getState().tabs).map((tab) => tab.id);
      selectTab(recent.current.find((id) => mine.includes(id)) ?? mine.at(-1) ?? null);
      return;
    }
    const shown = homeShown ? HOME : activeId;
    recent.current = [
      ...(shown ? [shown] : []),
      ...recent.current.filter((id) => id !== shown && open.includes(id)),
    ];
  }, [visible, activeId, open, homeShown]);

  const { close } = useHandlers({
    close(id: string) {
      if (visible) closePanelTab(id, chatId, recent.current, onClosePanel);
    },
  });
  useLayoutEffect(() => {
    if (visible) return registerPanelClose(closeTabRef, close);
  }, [visible, closeTabRef, close]);

  const { panelRef, switching, pick } = useTabSwitcher({ visible, full, chatId, open, recent });

  return (
    <div ref={panelRef} className="relative flex h-full min-w-0 flex-col">
      <BrowserTabStrip
        full={full}
        onClose={close}
        onFullView={onFullView}
        controlSlot={controlSlot}
        visible={visible}
        agentChat={agentChat}
        onOpenInBrowser={onOpenInBrowser}
      />
      {switching ? <TabSwitcher switching={switching} onPick={pick} home={full?.home} /> : null}
      {activeId ? (
        <PageSlot tabId={activeId} className="rounded-xl" />
      ) : (
        <div className="min-h-0 flex-1" />
      )}
    </div>
  );
}
