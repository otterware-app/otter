import { useLab } from "@otter/client/flags";
import { useEffect, useState, type ComponentProps } from "react";
import { useHandlers } from "@otter/client/use-latest";
import { track } from "@otter/client/usage";
import {
  INTERFACE_FONT_SIZE,
  SHOW_WORKSPACE_NAME,
  useInterfaceSetting,
  useInterfaceToggle,
  useNavigationStyle,
} from "../theme/interface-settings";
import { features } from "../features";
import type { PanelControls } from "../shell/top-bar";
import { usePanelAnimationSettings } from "../panel-animations";
import { mailPaneLayout, type Panel } from "./layout";
import { useHomePanes } from "./panes";
import { useBrowserDisplay, useHomeBrowser } from "./use-browser";
import type { MailWorkspace } from "./use-mail-workspace";
import type { HomeModules } from "./use-modules";
import type { HomeRoutes } from "./use-routes";

export function useRightPanel(
  routes: HomeRoutes,
  hasCalendars: boolean,
  leaveWorkspace: () => void,
) {
  const { settingsRoute, dismissSettings } = routes.settings;
  const isChats = routes.space?.kind === "chats";
  const [selected, setSelected] = useState<Panel | null>(() => {
    const saved = localStorage.getItem("gmail:right-panel");
    return saved === "agent" || saved === "calendar" ? saved : null;
  });
  const visible =
    settingsRoute || isChats || (selected === "calendar" && !hasCalendars) ? null : selected;
  const { select, toggleCalendarPanel } = useHandlers({
    select(panel: Panel | null) {
      if (panel) localStorage.setItem("gmail:right-panel", panel);
      else localStorage.removeItem("gmail:right-panel");
      setSelected(panel);
    },
    toggleCalendarPanel() {
      if (!hasCalendars) return false;
      dismissSettings();
      if (isChats) leaveWorkspace();
      select(visible === "calendar" ? null : "calendar");
    },
  });
  return { selected, visible, select, toggleCalendarPanel, hasCalendars };
}

export type RightPanel = ReturnType<typeof useRightPanel>;

export function useHomePanels({
  routes,
  modules,
  mail,
  agentChat,
  rightPanel,
  toggleChat,
  closePeek,
}: {
  routes: HomeRoutes;
  modules: HomeModules;
  mail: MailWorkspace;
  agentChat: { chatId: string } | null;
  rightPanel: RightPanel;
  toggleChat: () => void;
  closePeek: () => void;
}) {
  const { settingsRoute } = routes.settings;
  const { isCalendar, isChats, ownsMain } = modules;
  const display = useBrowserDisplay(routes, modules);
  const { visible, toggleCalendarPanel, hasCalendars } = rightPanel;
  const [mailSidebarOpen, setMailSidebarOpen] = useState(
    () => localStorage.getItem("gmail:sidebar-open") !== "0",
  );
  const [settingsSidebarOpen, setSettingsSidebarOpen] = useState(
    () => localStorage.getItem("gmail:settings-sidebar-open") !== "0",
  );
  const panelVisible = visible !== null;
  const navigation = useNavigationStyle();
  const showName = useInterfaceToggle(SHOW_WORKSPACE_NAME);
  const namedMenu = navigation === "menu" && showName;
  const compactRail = useLab("sidebar:compact-rail");
  const fontSize = useInterfaceSetting(INTERFACE_FONT_SIZE);
  const panes = useHomePanes({
    rail: navigation === "menu" ? 0 : (compactRail ? 2.25 : 2.5) * fontSize,
    leftWindowControls: features.windowControls === "left",
    namedMenu: namedMenu && features.historyButtons,
    sidebarOpen: settingsRoute ? settingsSidebarOpen : mailSidebarOpen,
    panel: visible,
    browserVisible: display.browserVisible && !display.browserFull,
    ownsMain,
  });
  const browser = useHomeBrowser(routes, modules, agentChat, display, panes.canSplit);
  const { browserVisible, toggleBrowser, chatPanelOpen } = browser;
  const sidebarOpen = settingsRoute ? settingsSidebarOpen : mailSidebarOpen && panes.sidebarFits;
  const animation = usePanelAnimationSettings(
    `${settingsRoute ? "settings" : "mail"}-${navigation}-${namedMenu}`,
  );
  const calendarShown = isCalendar || visible === "calendar";
  useEffect(() => {
    if (calendarShown) track("calendar_opened");
  }, [calendarShown]);

  const { toggleSidebar, showMailSidebar } = useHandlers({
    toggleSidebar() {
      closePeek();
      if (!panes.sidebarFits) rightPanel.select(null);
      const [key, setOpen] = settingsRoute
        ? (["gmail:settings-sidebar-open", setSettingsSidebarOpen] as const)
        : (["gmail:sidebar-open", setMailSidebarOpen] as const);
      localStorage.setItem(key, sidebarOpen ? "0" : "1");
      setOpen(!sidebarOpen);
    },
    showMailSidebar() {
      closePeek();
      if (!panes.sidebarFits) rightPanel.select(null);
      localStorage.setItem("gmail:sidebar-open", "1");
      setMailSidebarOpen(true);
    },
  });

  const content = mailPaneLayout({
    fullInbox: panes.fullInbox,
    hasList: mail.listAccount != null && !ownsMain,
    settings: !!settingsRoute,
    composing: routes.compose.composeOpen,
    reading: !!mail.selectedMessageId,
  });
  const controls: ComponentProps<typeof PanelControls> = {};
  if (!settingsRoute && !isChats) {
    controls.agent = { open: visible === "agent", onToggle: toggleChat };
    if (hasCalendars)
      controls.calendar = { open: visible === "calendar", onToggle: toggleCalendarPanel };
  } else if (!settingsRoute && features.browser) {
    controls.chatPanel = { open: chatPanelOpen, onToggle: toggleBrowser };
  }
  const panelCount = Object.keys(controls).length;
  const showPanelToggle = panelCount > 0 && !browserVisible && !panelVisible;
  return {
    panes,
    content,
    animation,
    navigation,
    namedMenu,
    compactRail,
    sidebarOpen,
    toggleSidebar,
    showMailSidebar,
    hasCalendars,
    panel: visible,
    split: browserVisible && !browser.fullView,
    browser,
    toggleCalendarPanel,
    controls,
    panelCount,
    showPanelToggle,
  };
}

export type HomePanels = ReturnType<typeof useHomePanels>;
