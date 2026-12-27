import { onBrowser } from "@otter/extension-browser/ui/bridge";
import { useShallow } from "zustand/react/shallow";
import { useEffect, useRef, useState, type MutableRefObject, type RefObject } from "react";
import {
  closeChatPage,
  ensureChatPage,
  routeLinks,
  useBrowser,
} from "@otter/extension-browser/ui/store";
import { isBlankPage } from "../../client/chat-details.ts";
import { browserActivity } from "../../client/agent-browser.ts";
import { features } from "@otter/otter-web/extension-kit/features";
import { useCommandHandlers } from "@otter/otter-web/extension-kit/keybindings/dispatch";
import { useLatest } from "@otter/client/use-latest";
import {
  closeChatTab,
  isOpenTab,
  openChatTab,
  showChatTab,
  useChats,
  type ChatTab,
  type Conversation,
} from "../../client/chat-store.ts";
import { mostRecentTab } from "@otter/otter-web/extension-kit/shell/panel-tabs";
import { openClawAgentId, useChatProvider } from "../../client/agent-providers.ts";
import type { ChatPanelControl } from "../chat-workspace";

/** The agent's browser, live: a tab of this device's, not one the chat keeps. */
export const LIVE_TAB = "agent-browser";

export function useWorkspaceTabs({
  chatId,
  convo,
  workspaceRef,
  closeTabRef,
  panelRef,
  onPanelOpen,
}: {
  chatId: string;
  convo?: Conversation;
  workspaceRef: RefObject<HTMLDivElement | null>;
  closeTabRef: MutableRefObject<(() => boolean) | null>;
  panelRef: MutableRefObject<ChatPanelControl | null>;
  onPanelOpen: (open: boolean) => void;
}) {
  const activeTab = useChats((s) => s.activeTabs[chatId]);
  const openPages = useBrowser(
    useShallow((s) => s.tabs.flatMap((t) => (t.chatId === chatId ? [t.chatTabId] : []))),
  );
  // A new tab is only this device's: its record elsewhere, or after its page went, has no page.
  const tabs = (convo?.tabs ?? []).filter(
    (t) =>
      isOpenTab(t) &&
      (features.browser || t.ref.kind !== "page") &&
      (!isBlankPage(t) || openPages.includes(t.id)),
  );
  const chatAgent = useChatProvider(convo);

  const { steps: browserSteps, done: browserDone } = browserActivity(convo?.turns ?? []);
  const run = useChats((s) => s.runs[chatId]?.requestId);
  const [liveClosed, setLiveClosed] = useState<string | null>(null);
  const [livePage, setLivePage] = useState<string | undefined>();
  const liveSession =
    chatAgent.provider?.liveBrowser && convo?.sessionId && browserSteps > 0 && liveClosed !== chatId
      ? convo.sessionId
      : null;
  const liveShown = liveSession !== null && (activeTab === LIVE_TAB || tabs.length === 0);
  const agentName =
    chatAgent.provider?.models.find((m) => m.slug === openClawAgentId(liveSession))?.name ??
    chatAgent.name;
  const shown = liveShown ? undefined : (tabs.find((t) => t.id === activeTab) ?? tabs.at(-1));
  useEffect(() => {
    routeLinks((url) => openChatTab(chatId, { kind: "page", url }, url));
    return () => routeLinks(null);
  }, [chatId]);
  const close = (tab: ChatTab) => {
    if (tab.ref.kind === "page") closeChatPage(chatId, tab.id);
    closeChatTab(chatId, tab.id);
  };
  useEffect(() => {
    closeTabRef.current = () => {
      if (liveShown) {
        setLiveClosed(chatId);
        return true;
      }
      if (!shown) return false;
      close(shown);
      return true;
    };
    return () => {
      closeTabRef.current = null;
    };
  });

  const recentRef = useRef<string[]>([]);
  const [livePageChatId, setLivePageChatId] = useState(chatId);
  if (livePageChatId !== chatId) {
    setLivePageChatId(chatId);
    if (livePage !== undefined) setLivePage(undefined);
  }

  const shownId = shown?.id;
  const previousChat = useRef(chatId);
  useEffect(() => {
    if (previousChat.current !== chatId) {
      previousChat.current = chatId;
      recentRef.current = [];
    }
    if (!shownId) return;
    recentRef.current = [shownId, ...recentRef.current.filter((id) => id !== shownId)];
  }, [chatId, shownId]);
  const previousTab = () => {
    const id = mostRecentTab(
      tabs.map((t) => t.id),
      shown?.id ?? "",
      recentRef.current,
    );
    if (!id) return false;
    showChatTab(chatId, id);
    return true;
  };
  useCommandHandlers({
    "tab.previous": (event) => {
      if (!(event.target instanceof Element)) return false;
      if (
        !workspaceRef.current?.contains(event.target) &&
        !event.target.closest("[data-browser-page]")
      )
        return false;
      return previousTab();
    },
  });
  // Control + Tab in one of the chat's pages (their keys never reach the window's dispatcher).
  useEffect(() => onBrowser("browser:previousTab", previousTab));
  const [panelHidden, setPanelHidden] = useState(false);
  const panelOpen = (tabs.length > 0 || liveSession !== null) && !panelHidden;
  // The agent starts browsing in a turn you're watching: show it, once a turn.
  const seenSteps = useRef({ chatId, browserSteps, shownFor: "" });
  useEffect(() => {
    const seen = seenSteps.current;
    seenSteps.current = { ...seen, chatId, browserSteps };
    if (seen.chatId !== chatId || browserSteps <= seen.browserSteps) return;
    if (!run || seen.shownFor === run) return;
    seenSteps.current.shownFor = run;
    setLiveClosed(null);
    showChatTab(chatId, LIVE_TAB);
    setPanelHidden(false);
  }, [chatId, browserSteps, run]);
  const newPage = () => {
    if (!features.browser) return;
    const id = `page:new:${crypto.randomUUID()}`;
    openChatTab(chatId, { kind: "page", url: "" }, "New tab", { id });
    ensureChatPage(chatId, id, "", "New tab");
    setPanelHidden(false);
  };
  useEffect(() => {
    panelRef.current = {
      toggle: () =>
        tabs.length === 0 && !liveSession ? newPage() : setPanelHidden((hidden) => !hidden),
      newPage,
    };
    return () => {
      panelRef.current = null;
    };
  });
  const onPanelOpenRef = useLatest(onPanelOpen);
  useEffect(() => onPanelOpenRef.current(panelOpen), [panelOpen, onPanelOpenRef]);

  const pages = tabs.filter((t) => t.ref.kind === "page");
  useEffect(() => {
    for (const tab of pages)
      if (tab.ref.kind === "page") ensureChatPage(chatId, tab.id, tab.ref.url, tab.title);
  });
  const openDetail = (tab: ChatTab) => {
    if (tab.ref.kind === "page" && !features.browser) {
      window.open(tab.ref.url, "_blank", "noopener");
      return;
    }
    openChatTab(chatId, tab.ref, tab.title, { id: tab.id });
    setPanelHidden(false);
  };

  const live = liveSession
    ? {
        sessionId: liveSession,
        shown: liveShown,
        agentName,
        page: livePage,
        activity: browserSteps + browserDone,
        browsing: Boolean(run) && browserSteps > browserDone,
        onPage: setLivePage,
        close: () => setLiveClosed(chatId),
      }
    : null;
  return {
    tabs,
    shown,
    live,
    panelOpen,
    newPage,
    close,
    openDetail,
    selectedAgent: chatAgent.selectedId ?? "",
  };
}

export type LiveTab = NonNullable<ReturnType<typeof useWorkspaceTabs>["live"]>;
