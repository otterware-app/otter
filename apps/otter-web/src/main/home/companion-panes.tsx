import { Suspense } from "react";
import { CHATS_SPACE } from "@otter/client/places";
import { AgentCorner } from "@otter/extension-agents/ui/agent-corner";
import { ChatWindow } from "@otter/extension-agents/ui/chat-window";
import { SCHEDULED_TASKS } from "@otter/extension-agents/ui/scheduled/navigation";
import { BrowserPanel } from "@otter/extension-browser/ui/browser-panel";
import type { FullView } from "@otter/extension-browser/ui/browser-tab-strip";
import { CalendarPanel } from "@otter/extension-calendar/ui/agenda";
import { useCalendar } from "@otter/extension-calendar/ui/calendar-store";
import { OtterCalendarIcon, OtterMailIcon } from "../shell/app-icons";
import { TitlebarInset } from "../shell/top-bar";
import { usePanelPresence } from "../panel-animations";
import { CompanionPane } from "./pane-frame";
import type { HomeAgent } from "./use-agent";
import type { AgentMail } from "./use-agent-mail";
import type { HomeBrowser } from "./use-browser";
import type { CloseTabs } from "./use-commands";
import type { MailWorkspace } from "./use-mail-workspace";
import type { HomeModules } from "./use-modules";
import type { HomePanels } from "./use-panels";
import type { HomeRoutes } from "./use-routes";

export function fullBrowserView(
  { workspace, isCalendar }: HomeModules,
  browser: HomeBrowser,
): FullView | null {
  if (!browser.fullView) return null;
  return {
    home: isCalendar
      ? { title: "Calendar", icon: <OtterCalendarIcon className="size-4" /> }
      : workspace
        ? { title: workspace.title, icon: <workspace.Icon className="size-4" /> }
        : { title: "Mail", icon: <OtterMailIcon className="size-4" /> },
    homeShown: browser.homeShown,
    onShowHome: browser.showHome,
    onShowPage: browser.showPage,
    onExit: () => browser.setFullView(false),
    leading: <TitlebarInset />,
  };
}

export function CompanionPanes({
  routes,
  modules,
  browser,
  panels,
  full,
  agentChat,
  closeTabRef,
}: {
  routes: HomeRoutes;
  modules: HomeModules;
  browser: HomeBrowser;
  panels: HomePanels;
  full: FullView | null;
  agentChat: HomeAgent["agentChat"];
  closeTabRef: CloseTabs["browser"];
}) {
  const { animation, panes, calendarPanelVisible } = panels;
  return (
    <>
      {modules.isBrowserModule ? null : (
        <CompanionPane
          kind="browser"
          pane={panes.browser}
          animation={animation}
          visible={browser.browserVisible}
          full={full}
        >
          <BrowserPanel
            visible={browser.browserVisible}
            closeTabRef={closeTabRef}
            onClosePanel={browser.closeBrowser}
            controlSlot={!calendarPanelVisible}
            full={full}
            onFullView={browser.setFullView}
            agentChat={agentChat}
            onOpenInBrowser={modules.browserModuleOn ? browser.openInBrowserModule : undefined}
          />
        </CompanionPane>
      )}
      <CompanionPane
        kind="calendar"
        pane={panes.calendar}
        animation={animation}
        visible={calendarPanelVisible}
      >
        <Suspense fallback={null}>
          <CalendarPanel
            onOpen={(event) => {
              if (!modules.isCalendar || routes.compose.composeOpen) modules.switchMode("calendar");
              useCalendar.getState().show(event);
            }}
          />
        </Suspense>
      </CompanionPane>
    </>
  );
}

export function AgentWindow({
  agent,
  agentMail,
  routes,
  modules,
  animation,
  openChatChange,
}: {
  agent: HomeAgent;
  agentMail: AgentMail;
  routes: HomeRoutes;
  modules: HomeModules;
  animation: HomePanels["animation"];
  openChatChange: MailWorkspace["links"]["openChatChange"];
}) {
  const { chatWindowShown, openWorkspace, closeChat, startNewChat, chatInputRef, toggleChat } =
    agent;
  const { go } = routes;
  const chatWindowPresent = usePanelPresence(
    chatWindowShown,
    animation.active,
    animation.durationMs,
  );
  if (!chatWindowPresent)
    return !modules.isChats || routes.settings.settingsRoute ? (
      <AgentCorner onOpen={toggleChat} />
    ) : null;
  return (
    <Suspense fallback={null}>
      <ChatWindow
        animationMs={animation.active ? animation.durationMs : 0}
        closing={!chatWindowShown}
        context={agentMail.context}
        onClearQuote={agentMail.clearQuote}
        onOpenChange={openChatChange}
        onOpenWorkspace={openWorkspace}
        onOpenTask={(key) => {
          closeChat();
          go({
            mailbox: CHATS_SPACE,
            label: SCHEDULED_TASKS,
            messageId: key,
            account: null,
            focusId: null,
          });
        }}
        onMinimize={closeChat}
        onShelve={closeChat}
        onNewChat={startNewChat}
        onOpenAgents={() => modules.switchMode("agent")}
        inputRef={chatInputRef}
      />
    </Suspense>
  );
}
