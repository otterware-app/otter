import { ComposeWorkspace } from "@otter/extension-mail/ui/compose/workspace";
import { PageHost } from "@otter/extension-browser/ui/page-host";
import { useAccounts } from "@otter/extension-mail/client/hooks";
import type { MailAccount } from "@otter/extension-mail/client/types";
import { useCalendarChanges } from "@otter/extension-calendar/ui/api";
import { calendarAccounts } from "@otter/extension-calendar/ui/calendars";
import { useCalendarPreferences } from "@otter/extension-calendar/ui/preferences";
import { ExtensionDialogs } from "./extensions/slots";
import { features } from "./features";
import { CommandKeys } from "./keybindings/dispatch";
import { HistorySwipeNavigation } from "./history-swipe";
import { ShortcutsDialog } from "./shell/shortcuts-dialog";
import { UndoCommands } from "@otter/extension-mail/ui/undo-commands";
import { useMailboxes } from "./mailboxes";
import { useSetupStage } from "./onboarding/onboarding";
import { SetupFlow } from "./onboarding/setup";
import { CommandPalette } from "./shell/command-palette";
import { PlaceMenu } from "./place-menu";
import { BrowserFrame } from "./home/browser-frame";
import { RightPanel } from "./home/companion-panes";
import { HomeFrame, TitlebarControls } from "./home/home-frame";
import { HomeNavigation, NavigationRail } from "./home/home-navigation";
import { HomeTour } from "./home/home-tour";
import { MailPanes } from "./home/mail-panes";
import { useHomePreload } from "./home/preload";
import { SidebarPane } from "./home/sidebar-pane";
import { useSidebarPeek } from "./home/sidebar-peek";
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

function useHasCalendars(accounts: MailAccount[] = []) {
  return calendarAccounts(accounts, useCalendarPreferences().off).length > 0;
}

function MailHome({ available, loading }: { available?: MailAccount[]; loading: boolean }) {
  const mailboxes = useMailboxes();
  const { accounts } = mailboxes;
  const ready = !loading && accounts.length > 0;
  useHomePreload(accounts, ready);
  useCalendarChanges(available);
  const hasCalendars = useHasCalendars(available);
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
  const { browser } = panels;
  const { closeTabs, paletteOpen, setPaletteOpen } = useHomeCommands({
    routes,
    agent,
    panels,
    mail,
    mode: modules.mode,
    mainHidden: browser.fullView && !browser.homeShown,
  });
  const hoverEdge = panels.sidebarOpen || settingsRoute ? undefined : peek.hover;
  const menu = panels.navigation === "menu";
  const navigation = (
    <HomeNavigation
      panels={panels}
      modules={modules}
      settings={routes.settings}
      accounts={accounts}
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
      <HomeFrame panels={panels} ownsMain={modules.ownsMain}>
        <div className="flex min-h-0 flex-1">
          {menu ? null : <NavigationRail onHoverEdge={hoverEdge}>{navigation}</NavigationRail>}
          <div className="relative isolate flex min-w-0 flex-1 pb-(--workspace-frame-gap)">
            {features.browser ? <PageHost compact={browser.browserVisible} /> : null}
            <BrowserFrame
              modules={modules}
              panels={panels}
              agentChat={agent.agentChat}
              closeTabRef={closeTabs.browser}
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
            </BrowserFrame>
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
        <TitlebarControls
          panels={panels}
          moduleMenu={menu ? navigation : null}
          onHoverSidebar={hoverEdge}
        />
      </HomeFrame>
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
          open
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
