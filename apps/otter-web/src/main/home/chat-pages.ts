import { useEffect } from "react";
import { useAutoSettleDays } from "@otter/extension-agents/client/auto-settle";
import { chatShelf, useNow } from "@otter/extension-agents/client/chat-shelves";
import { fileChatPage, showChatTab } from "@otter/extension-agents/client/chat-store";
import { useChats, type ChatsState } from "@otter/extension-agents/client/chat-state";
import { isPageVisible, onPageHidden } from "@otter/extension-browser/ui/page-host";
import { closeChatPage, closeChatPages, useBrowser } from "@otter/extension-browser/ui/store";

type ChatLife = Pick<ChatsState, "owner" | "ready" | "conversations" | "runs" | "watched">;

export function cleanChatPages(
  state: ChatLife,
  previous: ChatLife,
  now: number,
  autoSettleDays: number | null,
  visible = isPageVisible,
) {
  if (previous.owner && previous.owner !== state.owner) {
    closeChatPages(() => true);
    return;
  }
  // Restored tabs can arrive before the first list of chats.
  if (!state.ready || !useBrowser.getState().tabs.some((tab) => tab.chatId)) return;
  const chats = new Map(state.conversations.map((chat) => [chat.id, chat]));
  closeChatPages((id, tabId) => {
    const chat = chats.get(id);
    if (!chat) return true;
    // A settled chat can still be open for review. Its panel restores pages while mounted.
    if (visible(tabId) || state.watched === id || state.runs[id] || chat.openRequest) return false;
    return chatShelf(chat, { working: false, needsYou: false, now, autoSettleDays }) === "settled";
  });
}

/**
 * A chat's tabs are what the Browser has open for it. Its record alone can miss a page (one opened
 * before the chat was loaded, or since another device's copy) or have closed it elsewhere.
 */
export function fileChatPages() {
  for (const { chatId, chatTabId, url, title } of useBrowser.getState().tabs) {
    if (!chatId || !chatTabId) continue;
    const { ready, conversations } = useChats.getState();
    const chat = ready && conversations.find((c) => c.id === chatId);
    if (!chat) continue;
    const tab = chat.tabs.find((t) => t.id === chatTabId);
    if (!tab) fileChatPage(chatId, chatTabId, url, title);
    else if (tab.closedAt) closeChatPage(chatId, chatTabId);
  }
}

/** The page last picked in Browser is the one its chat shows. */
function showPicked(id: string | null) {
  const page = useBrowser.getState().tabs.find((tab) => tab.id === id);
  if (page?.chatId && page.chatTabId) showChatTab(page.chatId, page.chatTabId);
}

export function ChatPages() {
  const days = useAutoSettleDays();
  const now = useNow(30_000);
  useEffect(() => {
    const current = useChats.getState();
    cleanChatPages(current, current, now, days);
    const stopWatching = useChats.subscribe((state, previous) => {
      if (
        state.owner !== previous.owner ||
        state.ready !== previous.ready ||
        state.conversations !== previous.conversations ||
        state.runs !== previous.runs ||
        state.watched !== previous.watched
      )
        cleanChatPages(state, previous, Date.now(), days);
    });
    const stopHidden = onPageHidden(() => {
      const latest = useChats.getState();
      cleanChatPages(latest, latest, Date.now(), days);
    });
    return () => {
      stopWatching();
      stopHidden();
    };
  }, [days, now]);
  useEffect(() => {
    fileChatPages();
    const stopChats = useChats.subscribe((state, previous) => {
      if (state.conversations !== previous.conversations || state.ready !== previous.ready)
        fileChatPages();
    });
    const stopPages = useBrowser.subscribe((state, previous) => {
      if (state.tabs !== previous.tabs) fileChatPages();
      if (state.activeId !== previous.activeId) showPicked(state.activeId);
    });
    return () => {
      stopChats();
      stopPages();
    };
  }, []);
  return null;
}
