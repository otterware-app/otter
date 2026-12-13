import {
  closeChatPage,
  closePageRef,
  closeTab,
  closeTabOrLeavePinned,
  giveBack,
  panelTabs,
  selectTab,
  takeControl,
  useBrowser,
  type BrowserTab,
} from "./store";
import { uiHost } from "./host";
import { hostOf } from "@otter/client/web-address";
import { mostRecentTab } from "@otter/otter-web/extension-kit/shell/panel-tabs";
import { stripIds } from "./tab-switching";

export const tabTitle = (tab: BrowserTab) => tab.title || (tab.url ? hostOf(tab.url) : "New tab");

export const canResetPinnedTab = (tab: BrowserTab) =>
  Boolean(tab.pinned && tab.pinnedUrl && tab.url && tab.url !== tab.pinnedUrl);

// A menu can outlive a page's assignment to this chat. Read its current webContents ID too.
function ownedPage(tab: BrowserTab) {
  return useBrowser
    .getState()
    .tabs.find(
      (current) =>
        current.id === tab.id &&
        current.chatId === tab.chatId &&
        current.chatTabId === tab.chatTabId,
    );
}

function closeAgentTab(tab: BrowserTab): void {
  if (!tab.chatId || !tab.chatTabId) return;
  uiHost().closeChatPage?.(tab.chatId, tab.chatTabId);
  closeChatPage(tab.chatId, tab.chatTabId);
}

export function takeBack(tab: BrowserTab): boolean {
  const page = ownedPage(tab);
  if (!page?.chatId || !page.chatTabId) return false;
  takeControl(page.pageId);
  giveBack(page.id);
  uiHost().closeChatPage?.(page.chatId, page.chatTabId);
  return true;
}

export function closeBrowserTab(tab: BrowserTab): void {
  if (!ownedPage(tab)) return;
  if (!tab.chatId) {
    closeTab(tab.id);
    return;
  }
  const wasActive = useBrowser.getState().activeId === tab.id;
  closeAgentTab(tab);
  if (!wasActive) return;
  const { tabs, activeId } = useBrowser.getState();
  if (!tabs.some((t) => t.id === activeId)) selectTab(panelTabs(tabs).at(-1)?.id ?? null);
}

// In the module, ⌘W leaves a pinned page behind. Its own Close tab menu still removes it.
export function closeActiveBrowserTab(): boolean {
  const { tabs, activeId } = useBrowser.getState();
  const shown = tabs.find((tab) => tab.id === activeId);
  if (!shown) return false;
  if (shown.chatId) closeBrowserTab(shown);
  else closeTabOrLeavePinned(shown.id);
  return true;
}

export function closePanelTab(
  id: string,
  chatId: string | undefined,
  recent: string[],
  onClosePanel: () => void,
) {
  const { tabs, activeId, revealed } = useBrowser.getState();
  const tab = tabs.find((t) => t.id === id);
  if (!tab || (tab.chatId && tab.chatId !== chatId)) return;
  const ids = stripIds(tabs, chatId);
  if (ids.length === 1) onClosePanel();
  const next = mostRecentTab(ids, id, recent);
  if (tab.chatId) closeAgentTab(tab);
  else closeTab(id);
  // Stopping a sign-in can close a second page or reveal a new one.
  const after = useBrowser.getState();
  if (
    activeId === id &&
    next &&
    after.revealed === revealed &&
    stripIds(after.tabs, chatId).includes(next)
  )
    selectTab(next);
}

export function registerPanelClose(
  ref: { current: (() => boolean) | null },
  close: (id: string) => void,
) {
  const closePage = (id: string) => {
    if (closePageRef.current === closePage) close(id);
  };
  const closeShown = () => {
    if (ref.current !== closeShown) return false;
    const { activeId } = useBrowser.getState();
    if (activeId) closePage(activeId);
    return true;
  };
  ref.current = closeShown;
  closePageRef.current = closePage;
  return () => {
    if (ref.current === closeShown) ref.current = null;
    if (closePageRef.current === closePage) closePageRef.current = closeTab;
  };
}
