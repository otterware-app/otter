import { useHandlers } from "@otter/client/use-latest";
import { countSpace, track } from "@otter/client/usage";
import { useEffect, useRef, useState } from "react";
import { type ChatPanelControl } from "@otter/extension-agents/ui/chat-workspace";
import { useCommandHandlers } from "../keybindings/dispatch";
import { features } from "../features";
import {
  newTab,
  panelTabs,
  selectTab,
  useBrowser,
  useBrowserEvents,
} from "@otter/extension-browser/ui/store";
import { useShallow } from "zustand/react/shallow";
import type { HomeRoutes } from "./use-routes";
import type { HomeModules } from "./use-modules";

export function useHomeBrowser(
  { settings: { settingsRoute, dismissSettings } }: HomeRoutes,
  { isChats, isBrowserModule, openBrowserModule, goInWorkspace }: HomeModules,
  agentChat: { chatId: string } | null,
) {
  useBrowserEvents();
  const chatPanelRef = useRef<ChatPanelControl | null>(null);
  const [chatPanelOpen, setChatPanelOpen] = useState(false);
  const [browserOpen, setBrowserOpen] = useState(
    () => features.browser && localStorage.getItem("gmail:browser-open") === "1",
  );
  const [browserFull, setBrowserFull] = useState(
    () => localStorage.getItem("gmail:browser-full") === "1",
  );
  // The Browser module shows the pages itself: the panel beside steps aside, its tabs kept.
  const browserVisible = browserOpen && !settingsRoute && !isChats && !isBrowserModule;
  useEffect(() => {
    if (!browserVisible) return;
    track("browser_opened");
    countSpace("browser", true);
  }, [browserVisible]);
  const fullView = browserFull && browserVisible;
  // In full view the mode (Mail…) is a tab beside the pages: shown alone, as they are.
  // Shown until a page is revealed (a link opened): as of which reveal, then.
  const revealed = useBrowser((s) => s.revealed);
  const [homeAt, setHomeAt] = useState<number | null>(null);
  const homeShown = fullView && homeAt === revealed;
  const openBrowser = () => {
    localStorage.setItem("gmail:browser-open", "1");
    setBrowserOpen(true);
  };
  const setFullView = (full: boolean) => {
    localStorage.setItem("gmail:browser-full", full ? "1" : "0");
    setBrowserFull(full);
    setHomeAt(null);
  };
  const closeBrowser = () => {
    localStorage.setItem("gmail:browser-open", "0");
    setBrowserOpen(false);
    setFullView(false);
  };
  const toggleBrowser = () => {
    if (!features.browser || isBrowserModule) return false;
    if (isChats) {
      if (!chatPanelRef.current) return false;
      chatPanelRef.current.toggle();
      return;
    }
    if (browserVisible) {
      closeBrowser();
      return;
    }
    dismissSettings();
    const browser = useBrowser.getState();
    const pages = panelTabs(browser.tabs);
    if (!pages.some((tab) => tab.id === browser.activeId)) {
      const page = pages.at(-1);
      if (page) selectTab(page.id);
      else newTab();
    }
    openBrowser();
  };
  // Entering the Browser module leaves the panel's full view: the module is the full view.
  const { leaveFullView, reveal } = useHandlers({
    leaveFullView: () => setFullView(false),
    reveal: openBrowser,
  });
  const browserModuleOverFull = isBrowserModule && browserFull;
  useEffect(() => {
    if (browserModuleOverFull) leaveFullView();
  }, [browserModuleOverFull, leaveFullView]);
  // The panel's pages move to the module, open on the tab shown.
  const openInBrowserModule = () => {
    closeBrowser();
    openBrowserModule();
  };
  useEffect(() => {
    if (!revealed) return;
    dismissSettings();
    reveal();
  }, [revealed, dismissSettings, reveal]);
  // A page its agent opens while you're in the mail: the browser opens on it, as ChatGPT's does.
  const agentPages = useBrowser(
    useShallow((s) =>
      agentChat
        ? s.tabs.filter((t) => t.chatId === agentChat.chatId && t.keep).map((t) => t.id)
        : [],
    ),
  );
  const seenAgentPages = useRef<string[]>([]);
  useEffect(() => {
    const fresh = agentPages.filter((id) => !seenAgentPages.current.includes(id));
    seenAgentPages.current = agentPages;
    const page = fresh.at(-1);
    if (!page) return;
    reveal();
    selectTab(page);
  }, [agentPages, reveal]);

  useCommandHandlers({
    "browser.toggle": () => toggleBrowser(),
    "browser.fullView": () => {
      if (!features.browser || isChats || isBrowserModule) return false;
      if (!browserVisible) toggleBrowser();
      setFullView(!fullView);
    },
    "browser.newTab": () => {
      if (!features.browser) return false;
      if (isBrowserModule) {
        goInWorkspace({ location: "tab", item: newTab() });
        return;
      }
      if (isChats) {
        if (!chatPanelRef.current) return false;
        chatPanelRef.current.newPage();
        return;
      }
      newTab();
    },
  });
  const showHome = () => setHomeAt(revealed);
  const showPage = () => setHomeAt(null);
  return {
    browserVisible,
    browserFull,
    fullView,
    homeShown,
    ...useHandlers({
      showHome,
      showPage,
      setFullView,
      toggleBrowser,
      closeBrowser,
      openInBrowserModule,
    }),
    chatPanelRef,
    chatPanelOpen,
    setChatPanelOpen,
  };
}

export type HomeBrowser = ReturnType<typeof useHomeBrowser>;
