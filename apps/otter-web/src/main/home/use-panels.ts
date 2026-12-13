import { useEffect, useState, type ComponentProps } from "react";
import { useHandlers } from "@otter/client/use-latest";
import { track } from "@otter/client/usage";
import { features } from "../features";
import type { PanelControls } from "../shell/top-bar";
import { usePanelAnimationSettings } from "../panel-animations";
import { mailPaneLayout } from "./layout";
import { useHomePanes } from "./panes";
import type { HomeBrowser } from "./use-browser";
import type { MailWorkspace } from "./use-mail-workspace";
import type { HomeModules } from "./use-modules";
import type { HomeRoutes } from "./use-routes";

export function useHomePanels({
  routes,
  modules,
  mail,
  browser,
  hasCalendars,
  leaveWorkspace,
  closePeek,
}: {
  routes: HomeRoutes;
  modules: HomeModules;
  mail: MailWorkspace;
  browser: HomeBrowser;
  hasCalendars: boolean;
  leaveWorkspace: () => void;
  closePeek: () => void;
}) {
  const { settingsRoute, dismissSettings } = routes.settings;
  const { isCalendar, isChats, isBrowserModule, ownsMain } = modules;
  const { browserVisible, toggleBrowser, chatPanelOpen } = browser;
  const [calendarOpen, setCalendarOpen] = useState(
    () => localStorage.getItem("gmail:calendar-panel-open") === "1",
  );
  const [mailSidebarOpen, setMailSidebarOpen] = useState(
    () => localStorage.getItem("gmail:sidebar-open") !== "0",
  );
  const [settingsSidebarOpen, setSettingsSidebarOpen] = useState(
    () => localStorage.getItem("gmail:settings-sidebar-open") !== "0",
  );
  const sidebarOpen = settingsRoute ? settingsSidebarOpen : mailSidebarOpen;
  const calendarPanelVisible = calendarOpen && hasCalendars && !settingsRoute && !isChats;
  const animation = usePanelAnimationSettings(settingsRoute ? "settings" : "mail");
  const calendarShown = isCalendar || calendarOpen;
  useEffect(() => {
    if (calendarShown) track("calendar_opened");
  }, [calendarShown]);

  const { toggleSidebar, showMailSidebar, toggleCalendarPanel } = useHandlers({
    toggleSidebar() {
      closePeek();
      const [key, setOpen] = settingsRoute
        ? (["gmail:settings-sidebar-open", setSettingsSidebarOpen] as const)
        : (["gmail:sidebar-open", setMailSidebarOpen] as const);
      localStorage.setItem(key, sidebarOpen ? "0" : "1");
      setOpen(!sidebarOpen);
    },
    showMailSidebar() {
      closePeek();
      localStorage.setItem("gmail:sidebar-open", "1");
      setMailSidebarOpen(true);
    },
    toggleCalendarPanel() {
      if (!hasCalendars) return false;
      dismissSettings();
      if (isChats) leaveWorkspace();
      localStorage.setItem("gmail:calendar-panel-open", calendarPanelVisible ? "0" : "1");
      setCalendarOpen(!calendarPanelVisible);
    },
  });

  const panes = useHomePanes({ sidebarOpen, calendarPanelVisible, browserVisible, ownsMain });
  const content = mailPaneLayout({
    fullInbox: panes.fullInbox,
    hasList: mail.listAccount != null && !ownsMain,
    settings: !!settingsRoute,
    composing: routes.compose.composeOpen,
    reading: !!mail.selectedMessageId,
  });
  const controls: ComponentProps<typeof PanelControls> = {};
  if (!settingsRoute) {
    if (features.browser) {
      if (isChats) controls.chatPanel = { open: chatPanelOpen, onToggle: toggleBrowser };
      else if (!isBrowserModule)
        controls.browser = { open: browserVisible, onToggle: toggleBrowser };
    }
    if (hasCalendars && !isChats)
      controls.calendar = { open: calendarPanelVisible, onToggle: toggleCalendarPanel };
  }
  const panelCount = Object.keys(controls).length;
  const panelVisible = browserVisible || calendarPanelVisible;
  const showPanelToggle = panelCount > 0 && (isChats || !panelVisible);
  return {
    panes,
    content,
    animation,
    sidebarOpen,
    toggleSidebar,
    showMailSidebar,
    hasCalendars,
    calendarPanelVisible,
    toggleCalendarPanel,
    controls,
    panelCount,
    rightPanels: !panelCount ? "off" : panelVisible ? "open" : "none",
    showPanelToggle,
  };
}

export type HomePanels = ReturnType<typeof useHomePanels>;
