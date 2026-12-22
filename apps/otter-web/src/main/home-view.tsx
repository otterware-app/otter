import { ComposeWorkspace } from "@otter/extension-mail/ui/compose/workspace";
import type { CSSProperties } from "react";
import { PageHost } from "@otter/extension-browser/ui/page-host";
import { closePageRef } from "@otter/extension-browser/ui/store";
import { useAccounts } from "@otter/extension-mail/client/hooks";
import type { MailAccount } from "@otter/extension-mail/client/types";
import { cn } from "@otter/ui/lib/utils";
import { BrowserTabStrip } from "@otter/extension-browser/ui/browser-tab-strip";
import { useCalendarChanges } from "@otter/extension-calendar/ui/api";
import { calendarAccounts } from "@otter/extension-calendar/ui/calendars";
import { useCalendarPreferences } from "@otter/extension-calendar/ui/preferences";
import { ExtensionDialogs } from "./extensions/slots";
import { features } from "./features";
import { CommandKeys } from "./keybindings/dispatch";
import { HistorySwipeNavigation } from "./history-swipe";
import { ModuleNavigation } from "./shell/app-sidebar";
import { CommandPalette } from "./shell/command-palette";
import { ShortcutsDialog } from "./shell/shortcuts-dialog";
import { PanelControls, SidebarControl } from "./shell/top-bar";
import { UndoCommands } from "@otter/extension-mail/ui/undo-commands";
import { useMailboxes } from "./mailboxes";
import { useSetupStage } from "./onboarding/onboarding";
import { SetupFlow } from "./onboarding/setup";
import { PlaceMenu } from "./place-menu";
import { RightPanel, BrowserSplit, fullBrowserView } from "./home/companion-panes";
import { HomeTour } from "./home/home-tour";
import { MailPanes } from "./home/mail-panes";
import { useHomePreload } from "./home/preload";
import { SidebarPane } from "./home/sidebar-pane";
import { SidebarPeekEdge, useSidebarPeek } from "./home/sidebar-peek";
import { useHomeAgent } from "./home/use-agent";
import { useAgentMail } from "./home/use-agent-mail";
import { useHomeCommands } from "./home/use-commands";
import { useMailWorkspace } from "./home/use-mail-workspace";
import { useHomeModules, useReturnToMail } from "./home/use-modules";
import { useHomePanels, useRightPanel } from "./home/use-panels";
import { useHomeRoutes } from "./home/use-routes";
import { WorkspaceContent } from "./home/workspace-content";

export function HomeView() {
  const { data, isLoading } = useAccounts();
  const stage = useSetupStage();
  if (!isLoading && (!data?.length || stage === "setup")) return <SetupFlow />;
  return <MailHome available={data} loading={isLoading} />;
}

function MailHome({ available, loading }: { available?: MailAccount[]; loading: boolean }) {
  const mailboxes = useMailboxes();
  const { accounts } = mailboxes;
  const ready = !loading && accounts.length > 0;
  useHomePreload(accounts, ready);
  useCalendarChanges(available);
  const hasCalendars = calendarAccounts(available ?? [], useCalendarPreferences().off).length > 0;
  const routes = useHomeRoutes(mailboxes, ready);
  const { settingsRoute, openSettings } = routes.settings;
  const peek = useSidebarPeek(!settingsRoute);
  const mail = useMailWorkspace(routes, mailboxes, peek.close);
  const leaveWorkspace = useReturnToMail(routes, accounts[0]?.id ?? null);
  const rightPanel = useRightPanel(
    routes,
    hasCalendars && routes.space?.kind !== "browser",
    leaveWorkspace,
  );
  const agent = useHomeAgent(routes, leaveWorkspace, rightPanel);
  const agentMail = useAgentMail({
    accountIds: mail.accountIds,
    selectedMessageId: mail.selectedMessageId,
    readerAccount: mail.readerAccount,
    agentPanelOpen: agent.agentPanelOpen,
  });
  const modules = useHomeModules(routes, peek.close, leaveWorkspace, () =>
    agent.openWorkspace(agent.activeChatId),
  );
  const panels = useHomePanels({
    routes,
    modules,
    mail,
    agentChat: agent.agentChat,
    rightPanel,
    toggleChat: agent.toggleChat,
    closePeek: peek.close,
  });
  const { browser, animation, sidebarOpen, panelCount, controls } = panels;
  const hideWorkspace = browser.fullView && !browser.homeShown;
  const { closeTabs, paletteOpen, setPaletteOpen } = useHomeCommands({
    routes,
    agent,
    panels,
    mail,
    mode: modules.mode,
    mainHidden: hideWorkspace,
  });
  const full = fullBrowserView(modules, browser);
  const canPeek = !sidebarOpen && !settingsRoute;
  const menu = panels.navigation === "menu";
  const workspaceName = settingsRoute ? "Settings" : (modules.active?.manifest.title ?? "Mail");
  const navigation = (
    <ModuleNavigation
      navigation={panels.navigation}
      workspaceName={panels.namedMenu ? workspaceName : undefined}
      compact={panels.compactRail}
      mode={modules.mode}
      accounts={accounts}
      settingsPane={settingsRoute?.pane}
      onMode={(next) => {
        if (browser.browserVisible) browser.showHome();
        modules.switchMode(next);
      }}
      onOpenSettings={(pane) => openSettings({ pane })}
    />
  );

  return (
    <ComposeWorkspace
      onActiveDraft={agentMail.setComposer}
      panelWidth={panels.panel ? panels.panes[panels.panel].width : 0}
    >
      <CommandKeys />
      <PlaceMenu />
      {features.swipeNavigation ? <HistorySwipeNavigation /> : null}
      <div
        className="flex h-full flex-col bg-frame text-foreground"
        data-panel-animations={animation.active ? "true" : "false"}
        data-mail-layout={modules.ownsMain ? "split" : panels.panes.mailLayout}
        data-sidebar-open={sidebarOpen}
        data-navigation={panels.navigation}
        data-named-menu={panels.namedMenu || undefined}
        data-panel-toggle={panels.showPanelToggle}
        style={
          {
            "--workspace-rail-size": menu ? "2.5rem" : `${panels.panes.rail}px`,
            "--panel-animation-duration": `${animation.durationMs}ms`,
            "--workspace-panel-controls": panelCount,
            "--workspace-panel-extra": controls.agent
              ? "calc(var(--workspace-agent-width) - var(--workspace-titlebar-control-size))"
              : "0px",
          } as CSSProperties
        }
      >
        <div className="flex min-h-0 flex-1">
          {menu ? null : (
            <div
              data-app-sidebar=""
              className="drag-region relative flex w-(--workspace-rail-width) shrink-0 flex-col text-sidebar-foreground"
            >
              {canPeek ? <SidebarPeekEdge onHover={peek.hover} rail /> : null}
              <div className="h-(--workspace-topbar-height) shrink-0" />
              {navigation}
            </div>
          )}
          <div className="relative isolate flex min-w-0 flex-1 pb-(--workspace-frame-gap)">
            {/* Keep hosted pages in the frame's stacking context, under resize handles and the agent. */}
            {features.browser ? <PageHost compact={browser.browserVisible} /> : null}
            <div className={cn("relative flex min-w-0 flex-1", full && "flex-col")}>
              {full ? (
                <BrowserTabStrip
                  full={full}
                  onOpenInBrowser={
                    modules.browserModuleOn ? browser.openInBrowserModule : undefined
                  }
                  onClose={(id) => closePageRef.current(id)}
                  onFullView={browser.setFullView}
                  controlSlot={!panels.panel}
                  agentChat={agent.agentChat}
                />
              ) : null}
              <div
                data-mail-workspace=""
                data-under-tabs={full?.homeShown ? "" : undefined}
                inert={hideWorkspace}
                className={cn("relative flex min-h-0 min-w-0 flex-1", hideWorkspace && "hidden")}
              >
                <SidebarPane
                  panels={panels}
                  peek={peek}
                  routes={routes}
                  modules={modules}
                  mail={mail}
                  onNewChat={agent.startNewChat}
                />
                <MailPanes
                  panels={panels}
                  routes={routes}
                  mail={mail}
                  agentMail={agentMail}
                  onOpenChat={agent.openChat}
                  ownsMain={modules.ownsMain}
                  hasAccounts={!!available?.length}
                >
                  <WorkspaceContent
                    routes={routes}
                    mail={mail}
                    panels={panels}
                    modules={modules}
                    browser={browser}
                    closeTabs={closeTabs}
                    chatInputRef={agent.chatInputRef}
                  />
                </MailPanes>
              </div>
              <BrowserSplit
                modules={modules}
                browser={browser}
                panels={panels}
                full={full}
                agentChat={agent.agentChat}
                closeTabRef={closeTabs.browser}
              />
            </div>
            <RightPanel
              routes={routes}
              modules={modules}
              agent={agent}
              agentMail={agentMail}
              openChatChange={mail.links.openChatChange}
              panels={panels}
            />
          </div>
        </div>
        <SidebarControl
          moduleMenu={menu ? navigation : null}
          sidebarOpen={sidebarOpen}
          historyAtSidebarEdge={sidebarOpen && !browser.fullView}
          onToggleSidebar={panels.toggleSidebar}
          onHover={canPeek ? peek.hover : undefined}
        />
        {panelCount ? <PanelControls {...controls} /> : null}
      </div>
      <HomeTour
        ready={ready}
        routes={routes}
        agent={agent}
        showSidebar={panels.showMailSidebar}
        selectedMessageId={mail.selectedMessageId}
      />
      <UndoCommands />
      <ExtensionDialogs />
      <ShortcutsDialog onCustomize={() => openSettings({ pane: "keybindings" })} />
      {paletteOpen && accounts.length > 0 ? (
        <CommandPalette
          open={paletteOpen}
          onOpenChange={setPaletteOpen}
          accounts={accounts}
          tabs={mailboxes.tabs}
          selectedAccountId={mail.effectiveSpaceId}
          onOpenMessage={mail.links.handlePaletteOpenMessage}
          onSearchMail={mail.openSearch}
          onSelectAccount={mail.links.handleSelectAccount}
          onOpenChat={agent.openWorkspace}
          onNewChat={agent.startNewChat}
          onToggleBrowser={browser.toggleBrowser}
          onToggleCalendarPanel={panels.hasCalendars ? panels.toggleCalendarPanel : undefined}
          onCompose={() => routes.compose.openCompose()}
          onOpenSettings={(pane) => openSettings({ pane })}
          onNewCustomMailbox={() => openSettings({ pane: "mail", item: "new" })}
          onToggleChat={agent.toggleChat}
          onToggleSidebar={panels.toggleSidebar}
          onSync={mail.syncNow}
        />
      ) : null}
    </ComposeWorkspace>
  );
}
