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

export function useBrowserDisplay(
  { settings: { settingsRoute } }: HomeRoutes,
  { isChats, isBrowserModule }: HomeModules,
) {
  const [browserOpen, setBrowserOpen] = useState(
    () => features.browser && localStorage.getItem("gmail:browser-open") === "1",
  );
  const [browserFull, setBrowserFull] = useState(
    () => localStorage.getItem("gmail:browser-full") === "1",
  );
  const browserVisible = browserOpen && !settingsRoute && !isChats && !isBrowserModule;
  return { browserVisible, browserFull, setBrowserOpen, setBrowserFull };
}

function useSplitActivity(split: boolean, showHome: () => void, showPage: () => void) {
  // When the split folds into tabs, keep the last side used. Panel toggles and
  // resize handles sit outside both sides and shouldn't change that choice.
  useEffect(() => {
    if (!split) return;
    const remember = (event: Event) => {
      const target = event.target === window ? document.activeElement : event.target;
      if (!(target instanceof Element)) return;
      if (target.closest("[data-browser-page], [data-page-clip]")) showPage();
      else if (target.closest("[data-mail-workspace]")) showHome();
    };
    const controller = new AbortController();
    const options = { capture: true, passive: true, signal: controller.signal };
    document.addEventListener("pointerdown", remember, options);
    document.addEventListener("focusin", remember, options);
    document.addEventListener("wheel", remember, options);
    // Clicks inside a message iframe or an Electron guest don't bubble out.
    window.addEventListener("blur", remember, { signal: controller.signal });
    return () => controller.abort();
  }, [split, showHome, showPage]);
}

export function useHomeBrowser(
  { settings: { dismissSettings } }: HomeRoutes,
  { isChats, isBrowserModule, openBrowserModule, goInWorkspace }: HomeModules,
  agentChat: { chatId: string } | null,
  display: ReturnType<typeof useBrowserDisplay>,
  canSplit: boolean,
) {
  useBrowserEvents();
  const chatPanelRef = useRef<ChatPanelControl | null>(null);
  const [chatPanelOpen, setChatPanelOpen] = useState(false);
  const { browserVisible, browserFull, setBrowserOpen, setBrowserFull } = display;
  useEffect(() => {
    if (!browserVisible) return;
    track("browser_opened");
    countSpace("browser", true);
  }, [browserVisible]);
  const fullView = browserVisible && (browserFull || !canSplit);
  const revealed = useBrowser((s) => s.revealed);
  const [homeAt, setHomeAt] = useState<number | null>(canSplit && !browserFull ? revealed : null);
  const homeShown = fullView && homeAt === revealed;
  const { showHome, showPage } = useHandlers({
    showHome: () => setHomeAt(revealed),
    showPage: () => setHomeAt(null),
  });
  useSplitActivity(browserVisible && !fullView, showHome, showPage);
  const openBrowser = () => {
    localStorage.setItem("gmail:browser-open", "1");
    setBrowserOpen(true);
    if (!canSplit || browserFull) showPage();
    else if (!browserVisible || homeAt !== null) showHome();
  };
  const setFullView = (full: boolean) => {
    localStorage.setItem("gmail:browser-full", full ? "1" : "0");
    setBrowserFull(full);
    if (full) showPage();
  };
  const closeBrowser = () => {
    localStorage.setItem("gmail:browser-open", "0");
    setBrowserOpen(false);
    setFullView(false);
    showPage();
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
  // Browser already has its own full view.
  const { leaveFullView, reveal } = useHandlers({
    leaveFullView: () => setFullView(false),
    reveal: openBrowser,
  });
  const browserModuleOverFull = isBrowserModule && browserFull;
  useEffect(() => {
    if (browserModuleOverFull) leaveFullView();
  }, [browserModuleOverFull, leaveFullView]);
  // Keep the selected page when moving the split into Browser.
  const openInBrowserModule = () => {
    closeBrowser();
    openBrowserModule();
  };
  useEffect(() => {
    if (!revealed) return;
    dismissSettings();
    reveal();
  }, [revealed, dismissSettings, reveal]);
  // Reveal new pages from the active chat.
  const agentPages = useBrowser(
    useShallow((s) =>
      agentChat
        ? s.tabs.filter((t) => t.chatId === agentChat.chatId && t.keep).map((t) => t.id)
        : [],
    ),
  );
  const chatId = agentChat?.chatId;
  const seen = useRef({ chatId, agentPages });
  useEffect(() => {
    const previous = seen.current;
    seen.current = { chatId, agentPages };
    if (previous.chatId !== chatId) return;
    const page = agentPages.findLast((id) => !previous.agentPages.includes(id));
    if (!page) return;
    reveal();
    selectTab(page);
  }, [agentPages, chatId, reveal]);

  useCommandHandlers({
    "browser.toggle": () => toggleBrowser(),
    "browser.fullView": () => {
      if (!features.browser || isChats || isBrowserModule || !canSplit) return false;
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
  return {
    browserVisible,
    canSplit,
    fullView,
    homeShown,
    showHome,
    showPage,
    ...useHandlers({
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
