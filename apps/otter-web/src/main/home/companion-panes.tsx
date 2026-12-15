import { Suspense, useState } from "react";
import { CHATS_SPACE } from "@otter/client/places";
import { AgentPanel } from "@otter/extension-agents/ui/agent-panel";
import { SCHEDULED_TASKS } from "@otter/extension-agents/ui/scheduled/navigation";
import { BrowserPanel } from "@otter/extension-browser/ui/browser-panel";
import type { FullView } from "@otter/extension-browser/ui/browser-tab-strip";
import { CalendarPanel } from "@otter/extension-calendar/ui/agenda";
import { useCalendar } from "@otter/extension-calendar/ui/calendar-store";
import { OtterCalendarIcon, OtterMailIcon } from "../shell/app-icons";
import { TitlebarInset } from "../shell/top-bar";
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
    canSplit: browser.canSplit,
    leading: <TitlebarInset fullView />,
  };
}

export function BrowserSplit({
  modules,
  browser,
  panels,
  full,
  agentChat,
  closeTabRef,
}: {
  modules: HomeModules;
  browser: HomeBrowser;
  panels: HomePanels;
  full: FullView | null;
  agentChat: HomeAgent["agentChat"];
  closeTabRef: CloseTabs["browser"];
}) {
  if (modules.isBrowserModule) return null;
  const { animation, panes } = panels;
  return (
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
        controlSlot={!panels.panel}
        full={full}
        onFullView={browser.setFullView}
        agentChat={agentChat}
        onOpenInBrowser={modules.browserModuleOn ? browser.openInBrowserModule : undefined}
      />
    </CompanionPane>
  );
}

export function RightPanel({
  agent,
  agentMail,
  routes,
  modules,
  panels,
  openChatChange,
}: {
  agent: HomeAgent;
  agentMail: AgentMail;
  routes: HomeRoutes;
  modules: HomeModules;
  panels: HomePanels;
  openChatChange: MailWorkspace["links"]["openChatChange"];
}) {
  const { openWorkspace, closeChat, startNewChat, chatInputRef } = agent;
  const { go } = routes;
  const { panel, panes, animation } = panels;
  // Retain the outgoing content until the frame finishes sliding closed.
  const [last, setLast] = useState(panel ?? "agent");
  if (panel && panel !== last) setLast(panel);
  return (
    <CompanionPane kind="panel" pane={panes[panel ?? last]} animation={animation} visible={!!panel}>
      <Suspense fallback={null}>
        {(panel ?? last) === "calendar" ? (
          <CalendarPanel
            onOpen={(event) => {
              if (!modules.isCalendar || routes.compose.composeOpen) modules.switchMode("calendar");
              useCalendar.getState().show(event);
            }}
          />
        ) : (
          <AgentPanel
            closing={!panel}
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
            onClose={closeChat}
            onNewChat={startNewChat}
            onOpenAgents={() => modules.switchMode("agent")}
            inputRef={chatInputRef}
          />
        )}
      </Suspense>
    </CompanionPane>
  );
}
