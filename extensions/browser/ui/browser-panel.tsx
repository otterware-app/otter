import { useLayoutEffect, useRef, type MutableRefObject } from "react";
import { useShallow } from "zustand/react/shallow";
import { PageSlot } from "./page-host";
import { selectTab, useBrowser } from "./store";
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
    const pages = open.filter((id) => id !== HOME);
    if (!pages.length) {
      onClosePanel();
      return;
    }
    if (!activeId || !pages.includes(activeId)) {
      selectTab(recent.current.find((id) => pages.includes(id)) ?? pages.at(-1)!);
      return;
    }
    const shown = homeShown ? HOME : activeId;
    recent.current = [
      ...(shown ? [shown] : []),
      ...recent.current.filter((id) => id !== shown && open.includes(id)),
    ];
  }, [visible, activeId, open, homeShown, onClosePanel]);

  const { close } = useHandlers({
    close(id: string) {
      if (visible) closePanelTab(id, chatId, recent.current);
    },
  });
  useLayoutEffect(() => {
    if (visible) return registerPanelClose(closeTabRef, close);
  }, [visible, closeTabRef, close]);

  const { panelRef, switching, pick } = useTabSwitcher({ visible, full, chatId, open, recent });

  return (
    <div ref={panelRef} className="relative flex h-full min-w-0 flex-col">
      {!full ? (
        <BrowserTabStrip
          full={null}
          onClose={close}
          onFullView={onFullView}
          controlSlot={controlSlot}
          visible={visible}
          agentChat={agentChat}
          onOpenInBrowser={onOpenInBrowser}
        />
      ) : null}
      {switching ? <TabSwitcher switching={switching} onPick={pick} home={full?.home} /> : null}
      {activeId ? (
        <PageSlot
          tabId={activeId}
          className={
            full ? "rounded-(--workspace-pane-radius)" : "rounded-r-(--workspace-pane-radius)"
          }
        />
      ) : (
        <div className="min-h-0 flex-1" />
      )}
    </div>
  );
}
