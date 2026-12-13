import { listen } from "@otter/client/bridge";
import { useHandlers } from "@otter/client/use-latest";
import { count, track } from "@otter/client/usage";
import { ExtensionDialogs } from "./extensions/slots";
import { CHATS_SPACE } from "@otter/client/places";
import {
  Suspense,
  lazy,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { ArrowLeftIcon } from "lucide-react";
import { EmptyState } from "@otter/ui/components/empty-state";
import { UndoCommands } from "./mail/undo-commands";
import { AppSidebar, ModuleRail } from "./mail/app-sidebar";
import { SidebarPeekCard, useSidebarPeek } from "./home/sidebar-peek";
import { MessageList } from "./mail/message-list";
import { MessageReader } from "./mail/message-reader";
import { CommandPalette } from "./mail/command-palette";
import { BrowserPanel } from "./browser/browser-panel";
import { BrowserTabStrip, type FullView } from "./browser/browser-tab-strip";
import { closePageRef } from "@otter/browser/ui/store";
import { BrowserMain } from "./browser/browser-workspace";
import { OtterCalendarIcon, OtterMailIcon } from "./mail/app-icons";
import { PageHost } from "@otter/browser/ui/page-host";
import { AgentCorner } from "./agent/agent-corner";
import { ChatWindow } from "./agent/chat-window";
import { ChatWorkspace } from "./agent/chat-workspace";
import { SCHEDULED_TASKS } from "./agent/scheduled/navigation";
import { ScheduledTasksView } from "./agent/scheduled/scheduled-tasks";
import { CalendarView } from "./calendar/calendar-view";
import { calendarAccounts } from "./calendar/calendars";
import { CalendarPanel } from "./calendar/agenda";
import { useCalendar } from "./calendar/calendar-store";
import { useCalendarPreferences } from "./calendar/preferences";
import type { CalendarMode } from "./calendar/dates";
import { useMailChatContext } from "@otter/client/agents/chat-context";
import {
  PanelControls,
  SidebarControl,
  TitleControls,
  TitleTrailing,
  PanelControlSlot,
  TitlebarInset,
  SidebarTitle,
} from "./mail/top-bar";
import { usePanelAnimationSettings, usePanelPresence } from "./panel-animations";
import {
  useCommandHandlers,
  useKeybindingContext,
  useKeybindingDispatcher,
} from "./keybindings/dispatch";
import { MAILBOX_JUMP_COMMANDS } from "./keybindings/commands";
import { ShortcutText } from "./keybindings/store";
import {
  useAccounts,
  useGlobalSyncStatus,
  useWriteFailureToasts,
  useExternalMailChanges,
} from "@otter/client/mail/hooks";
import { useCalendarChanges } from "./calendar/api";
import type { QuoteContext } from "@otter/client/agents/chat-context";
import type { MessageSummary } from "@otter/client/mail/types";
import { ALL_MAIL_LABEL_ID, ARCHIVE_LABEL_ID } from "@otter/client/mail/label-names";
import { capabilitiesOf } from "@otter/client/mail/capabilities";
import { features } from "./features";
import { useMailboxes, type MailboxLabels } from "./mailboxes";
import { NEW_CHAT } from "./mail/spaces";
import { useSignInAlerts } from "./mail/sync-health";
import { PlaceMenu } from "./place-menu";
import { HistorySwipeNavigation } from "./history-swipe";
import {
  endTour,
  getSetupStage,
  markSetUp,
  offerTour,
  useSetupStage,
  useTourRequested,
} from "./onboarding/onboarding";
import { cn } from "@otter/ui/lib/utils";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { Button, IconButton } from "@otter/ui/components/button";
import { appApi } from "./app-api";
import { useHomePanes, PaneResizer } from "./home/panes";
import { useHomeRoutes } from "./home/use-routes";
import { NewMessageView, SettingsPage, SettingsNav, useHomePreload } from "./home/preload";
import { useManualSync } from "./mail/use-manual-sync";
import { useMailView, useMailLinks } from "./home/mail";
import { useMailSearch } from "./home/use-search";
import { useHomeAgent } from "./home/use-agent";
import { useHomeBrowser } from "./home/use-browser";
import { useHomeModules, useReturnToMail } from "./home/use-modules";

const SetupFlow = lazy(() => import("./onboarding/setup").then((m) => ({ default: m.SetupFlow })));
const Tour = lazy(() => import("./onboarding/tour").then((m) => ({ default: m.Tour })));

// Left to CSS (the root's data attributes) and made once: the list then keeps its props, and
// skips re-rendering, when the sidebar or a panel opening flips the layout.
const LIST_LEADING = (
  <span className="contents [[data-sidebar-open=true]_&]:hidden">
    <TitlebarInset />
  </span>
);
const LIST_TRAILING = (
  <span className="hidden [[data-mail-layout=full][data-right-panels=none]_&]:contents">
    <PanelControlSlot />
  </span>
);

const PANE = "min-h-0 overflow-hidden";
const CARD = `${PANE} relative pr-1 before:pointer-events-none before:absolute before:left-0 before:right-1 before:bottom-0 before:top-(--workspace-card-top) before:-z-10 before:rounded-xl after:pointer-events-none after:absolute after:left-0 after:right-1 after:bottom-0 after:top-(--workspace-card-top) after:z-30 after:rounded-xl after:border after:border-(--panel-edge) dark:after:border-[0.5px]`;
const PANE_SIDEBAR = `${PANE} relative text-sidebar-foreground`;
const PANE_LIST = `${CARD} before:bg-canvas`;
const PANE_MAIN = PANE_LIST;
const PANE_BROWSER = PANE_LIST;
// The list and the reader side by side are one panel (Linear's): the list's edge is the
// line between them. The browser stays a card of its own.
const JOINED_LIST = "pr-0 before:right-0 after:right-0 before:rounded-r-none after:rounded-r-none";
const JOINED_MAIN =
  "before:rounded-l-none after:rounded-l-none after:border-l-0 dark:after:border-l-0";
const PANE_FRAME =
  "flex min-h-0 shrink-0 overflow-hidden [[data-panel-animations=true]_&]:transition-[width] [[data-panel-animations=true]_&]:[transition-duration:var(--panel-animation-duration)] [[data-panel-animations=true]_&]:ease-out";

export function HomeView() {
  const accountsQuery = useAccounts();
  const stage = useSetupStage();
  const loaded = !accountsQuery.isLoading;
  if (loaded && ((accountsQuery.data ?? []).length === 0 || stage === "setup")) {
    return (
      <Suspense fallback={null}>
        <SetupFlow />
      </Suspense>
    );
  }
  return <MailHome />;
}

function MailHome() {
  const accountsQuery = useAccounts();
  const mailboxes = useMailboxes();
  const accounts = mailboxes.accounts;
  const accountIds = useMemo(() => accounts.map((a) => a.id), [accounts]);
  const firstRealAccountId = accounts[0]?.id ?? null;
  const ready = !accountsQuery.isLoading && accounts.length > 0;
  useHomePreload(accounts, ready);
  const routes = useHomeRoutes(mailboxes, ready);
  const {
    mailLoc,
    initialized,
    go,
    leaveSettings,
    space,
    settings: { settingsRoute, openSettings, dismissSettings },
    compose: { composeOpen, openCompose, closeCompose, mailtoPrefill, mailtoSeq },
    dismissOverlay,
  } = routes;
  const sidebarPeek = useSidebarPeek();
  const mail = useMailView(routes, mailboxes);
  const {
    readerAccount,
    composeAccountId,
    effectiveSpaceId,
    selectedLabelId,
    selectedMessageId,
    focusedMessageId,
  } = mail;
  const {
    autoFocusDraft,
    goToSpace,
    goTo,
    openChatChange,
    handleSelectMessage,
    handleSelectAccount,
    handlePaletteOpenMessage,
  } = useMailLinks(routes, mailboxes, sidebarPeek.close);
  const { mode: search, openSearch } = useMailSearch(routes, accountIds, sidebarPeek.close);
  const closeMessage = () => go({ messageId: null });

  const leaveWorkspace = useReturnToMail(routes, firstRealAccountId);
  const {
    activeChatId,
    agentChat,
    chatInputRef,
    chatWindowOpen,
    chatWindowShown,
    openChat,
    closeChat,
    toggleChat,
    startNewChat,
    openWorkspace,
    pendingQuote,
    setPendingQuote,
  } = useHomeAgent(routes, leaveWorkspace);
  const modules = useHomeModules(routes, sidebarPeek.close, leaveWorkspace, () =>
    openWorkspace(activeChatId),
  );
  const {
    mode,
    switchMode,
    goInWorkspace,
    browserModuleOn,
    ownsMain,
    workspace,
    isCalendar,
    isChats,
    isBrowserModule,
    workspaceItem,
  } = modules;
  const {
    browserVisible,
    browserFull,
    fullView,
    homeShown,
    showHome,
    showPage,
    setFullView,
    toggleBrowser,
    closeBrowser,
    openInBrowserModule,
    chatPanelRef,
    chatPanelOpen,
    setChatPanelOpen,
  } = useHomeBrowser(routes, modules, agentChat);
  const browserItem = space?.kind === "browser" ? (mailLoc?.messageId ?? null) : null;
  const [paletteOpen, setPaletteOpen] = useState(false);
  const closeBrowserTabRef = useRef<(() => boolean) | null>(null);
  const browserModuleCloseTabRef = useRef<(() => boolean) | null>(null);
  const closeWorkspaceTabRef = useRef<(() => boolean) | null>(null);

  const { closeWindow } = useHandlers({
    closeWindow() {
      if (browserModuleCloseTabRef.current?.()) return;
      if (closeBrowserTabRef.current?.()) return;
      if (closeWorkspaceTabRef.current?.()) return;
      if (chatWindowShown) closeChat();
      else void appApi.closeMainWindow();
    },
  });
  useEffect(() => listen("window:closeRequest", closeWindow), [closeWindow]);

  const globalSync = useGlobalSyncStatus(accountIds);
  const syncNow = useManualSync(accountIds, globalSync.anySyncing);
  useWriteFailureToasts();
  useSignInAlerts();
  useExternalMailChanges();
  useCalendarChanges(accountsQuery.data);

  const [calendarPanelOpen, setCalendarPanelOpen] = useState(
    () => localStorage.getItem("gmail:calendar-panel-open") === "1",
  );
  const [mailSidebarOpen, setMailSidebarOpen] = useState(
    () => localStorage.getItem("gmail:sidebar-open") !== "0",
  );
  const [settingsSidebarOpen, setSettingsSidebarOpen] = useState(
    () => localStorage.getItem("gmail:settings-sidebar-open") !== "0",
  );
  const sidebarOpen = settingsRoute ? settingsSidebarOpen : mailSidebarOpen;
  const hasCalendars =
    calendarAccounts(accountsQuery.data ?? [], useCalendarPreferences().off).length > 0;
  const calendarPanelVisible = calendarPanelOpen && hasCalendars && !settingsRoute && !isChats;
  const { active: panelAnimationsActive, durationMs: panelAnimationDurationMs } =
    usePanelAnimationSettings(settingsRoute ? "settings" : "mail");
  const calendarShown = isCalendar || calendarPanelOpen;
  useEffect(() => {
    if (calendarShown) track("calendar_opened");
  }, [calendarShown]);
  useEffect(() => {
    if (!selectedMessageId) return;
    track("first_conversation_opened");
    count("conversations_opened");
  }, [selectedMessageId]);
  const {
    sidebar: {
      width: sidebarWidth,
      start: sidebarStart,
      paneRef: sidebarPaneRef,
      frameRef: sidebarFrameRef,
    },
    list: { width: listWidth, start: listStart, paneRef: listPaneRef },
    browser: {
      width: browserWidth,
      start: browserStart,
      paneRef: browserPaneRef,
      frameRef: browserFrameRef,
    },
    calendar: {
      width: calendarWidth,
      start: calendarStart,
      paneRef: calendarPaneRef,
      frameRef: calendarFrameRef,
    },
    mailLayout,
    fullInbox,
  } = useHomePanes({ sidebarOpen, calendarPanelVisible, browserVisible, ownsMain });

  const browserPresent = usePanelPresence(
    browserVisible,
    panelAnimationsActive,
    panelAnimationDurationMs,
  );
  const calendarPanelPresent = usePanelPresence(
    calendarPanelVisible,
    panelAnimationsActive,
    panelAnimationDurationMs,
  );
  const toggleSidebar = () => {
    const [key, setOpen] = settingsRoute
      ? ["gmail:settings-sidebar-open", setSettingsSidebarOpen]
      : ["gmail:sidebar-open", setMailSidebarOpen];
    setOpen((open) => {
      localStorage.setItem(key, open ? "0" : "1");
      return !open;
    });
  };
  const [chatSelection, setChatSelection] = useState<MessageSummary[]>([]);
  const toggleCalendarPanel = () => {
    if (!hasCalendars) return false;
    dismissSettings();
    if (isChats) leaveWorkspace();
    const open = !calendarPanelVisible;
    localStorage.setItem("gmail:calendar-panel-open", open ? "1" : "0");
    setCalendarPanelOpen(open);
  };
  const settingsSidebarPresent = usePanelPresence(
    sidebarOpen,
    panelAnimationsActive,
    panelAnimationDurationMs,
  );
  const chatWindowPresent = usePanelPresence(
    chatWindowShown,
    panelAnimationsActive,
    panelAnimationDurationMs,
  );
  const agentCornerShown = !isChats || settingsRoute;
  useEffect(() => {
    if (accountsQuery.isLoading || accounts.length === 0 || getSetupStage()) return;
    markSetUp();
    offerTour();
  }, [accountsQuery.isLoading, accounts.length]);
  const tourRequested = useTourRequested();
  useEffect(() => {
    if (!tourRequested) return;
    dismissOverlay();
    localStorage.setItem("gmail:sidebar-open", "1");
    // oxlint-disable-next-line react/set-state-in-effect -- The tour asks for the sidebar.
    setMailSidebarOpen(true);
  }, [tourRequested, dismissOverlay]);

  const advanceRef = useRef<(fromMessageId: string) => boolean>(() => false);
  const handleReaderAdvance = () => {
    if (!selectedMessageId || !advanceRef.current(selectedMessageId)) closeMessage();
  };

  useKeybindingDispatcher();
  useKeybindingContext("settingsOpen", settingsRoute !== null);
  useKeybindingContext("workspaceOpen", ownsMain && !settingsRoute);
  useKeybindingContext("messageOpen", selectedMessageId !== null);
  const jumpToMailbox = (index: number) => {
    const tab = mailboxes.tabs[index];
    if (!tab) return false;
    handleSelectAccount(tab.id);
  };
  useCommandHandlers({
    "commandPalette.toggle": () => setPaletteOpen((o) => !o),
    "sidebar.toggle": () => toggleSidebar(),
    "calendar.togglePanel": () => toggleCalendarPanel(),
    "search.focus": () => openSearch(),
    "compose.new": () => openCompose(),
    "keybindings.show": () => openSettings({ pane: "keybindings" }),
    "go.inbox": () => goTo("INBOX"),
    "go.sent": () => goTo("SENT"),
    "go.starred": () => goTo("STARRED"),
    "go.drafts": () => goTo("DRAFT"),
    "go.allMail": () =>
      goTo((account) =>
        capabilitiesOf(account).archiveFolder ? ARCHIVE_LABEL_ID : ALL_MAIL_LABEL_ID,
      ),
    "message.close": () => closeMessage(),
    ...Object.fromEntries(
      MAILBOX_JUMP_COMMANDS.map((command, i) => [command, () => jumpToMailbox(i)]),
    ),
  });

  const peeking = sidebarPeek.open && !sidebarOpen && !settingsRoute;
  const mailChatContext = useMailChatContext({
    accountId: selectedMessageId ? readerAccount : null,
    messageId: selectedMessageId,
    selectedRows: chatSelection,
    quote: pendingQuote,
  });
  const hasListTarget = mail.listAccount != null && !ownsMain;
  const showMain =
    !!settingsRoute || !fullInbox || !hasListTarget || !!selectedMessageId || composeOpen;
  const listVisible = hasListTarget && !settingsRoute && !composeOpen && (!fullInbox || !showMain);
  const joined = listVisible && showMain;

  const readerOwnsBand =
    !settingsRoute && !(composeOpen && composeAccountId) && !!readerAccount && !!selectedMessageId;
  const panelControls = settingsRoute
    ? 0
    : isChats
      ? Number(features.browser)
      : Number(features.browser && !isBrowserModule) + Number(hasCalendars);
  const browserToggleRoom =
    panelControls > 0 && (isChats || (!browserVisible && !calendarPanelVisible));
  const titleTrailing = <TitleTrailing showPanelToggle={browserToggleRoom} />;
  const titlebarInset = <TitlebarInset />;
  const full: FullView | null = fullView
    ? {
        home: isCalendar
          ? { title: "Calendar", icon: <OtterCalendarIcon className="size-4" /> }
          : workspace
            ? { title: workspace.title, icon: <workspace.Icon className="size-4" /> }
            : { title: "Mail", icon: <OtterMailIcon className="size-4" /> },
        homeShown,
        onShowHome: showHome,
        onShowPage: showPage,
        onExit: () => setFullView(false),
        leading: titlebarInset,
      }
    : null;
  const readerLeading = fullInbox ? (
    <>
      {sidebarOpen ? null : titlebarInset}
      <HintTooltip label="Back to message list" hint={<ShortcutText command="message.close" />}>
        <IconButton label="Back to message list" onClick={closeMessage}>
          <ArrowLeftIcon className="size-4" />
        </IconButton>
      </HintTooltip>
    </>
  ) : undefined;
  const h = useHandlers({
    go,
    closeMessage,
    goToSpace,
    switchMode,
    startNewChat,
    openSettings,
    composeFromSidebar: () => {
      sidebarPeek.close();
      openCompose();
    },
    handleSelectMessage,
    handleReaderAdvance,
    openChat,
    quote: (q: QuoteContext) => {
      if (chatWindowOpen) setPendingQuote(q);
    },
    openCompose,
  });
  const mailboxLabels: MailboxLabels | undefined = (
    search ? search.accountIds.length > 1 : mail.spansMailboxes
  )
    ? "all"
    : mail.alias
      ? undefined
      : "aliases";
  const renderReader = (
    leading: ReactNode = readerLeading,
    trailing: ReactNode = titleTrailing,
  ) => (
    <MessageReader
      titleLeading={leading}
      titleTrailing={trailing}
      accountId={readerAccount ?? ""}
      messageId={focusedMessageId ?? selectedMessageId}
      listLabelId={mail.listLabelId}
      alias={mail.alias}
      mailboxLabels={mailboxLabels}
      autoFocusDraft={autoFocusDraft}
      single={focusedMessageId != null}
      onShowConversation={() => h.go({ focusId: null })}
      onDeselect={h.closeMessage}
      onAdvance={h.handleReaderAdvance}
      onOpenChat={h.openChat}
      onQuote={h.quote}
      onComposeTo={(email) => h.openCompose({ to: email, cc: "", subject: "", body: "" })}
      onSearchSender={(email) => openSearch(`from:${email}`)}
    />
  );
  // With the sidebar hidden and no list pane, this band is the window's first:
  // it needs the traffic-light clearance and the toggle to bring the sidebar
  // (and Settings' Back button) back.
  const mainIsLeftmost = !sidebarOpen && !listVisible;
  const titleControls = (
    <TitleControls
      leading={mainIsLeftmost ? titlebarInset : null}
      syncing={globalSync.syncing}
      syncLabel={globalSync.label}
      showPanelToggle={browserToggleRoom}
    />
  );
  const sidebar = (
    <AppSidebar
      accounts={accounts}
      tabs={mailboxes.tabs}
      mode={mode}
      spaceId={effectiveSpaceId}
      labelId={selectedLabelId}
      workspace={
        workspace
          ? { workspace, location: selectedLabelId, item: workspaceItem, go: goInWorkspace }
          : null
      }
      browser={
        isBrowserModule ? { location: selectedLabelId, item: browserItem, go: goInWorkspace } : null
      }
      composing={composeOpen}
      searching={!!search}
      onGo={h.goToSpace}
      onMoveMailbox={mailboxes.move}
      onSelectChat={(id) => h.go({ label: id }, true)}
      onNewChat={h.startNewChat}
      onCompose={h.composeFromSidebar}
      onSearch={() => openSearch()}
      onOpenSettings={(pane, item) => h.openSettings({ pane, item })}
    />
  );
  return (
    <>
      <PlaceMenu />
      {features.swipeNavigation ? <HistorySwipeNavigation /> : null}
      <div
        className="flex h-full flex-col bg-frame text-foreground"
        data-panel-animations={panelAnimationsActive ? "true" : "false"}
        data-mail-layout={ownsMain ? "split" : mailLayout}
        data-sidebar-open={sidebarOpen}
        data-right-panels={
          !panelControls ? "off" : browserVisible || calendarPanelVisible ? "open" : "none"
        }
        style={
          {
            "--panel-animation-duration": `${panelAnimationDurationMs}ms`,
            "--workspace-panel-controls": panelControls,
          } as CSSProperties
        }
      >
        <div className="flex min-h-0 flex-1">
          <div
            data-app-sidebar=""
            className="drag-region relative flex w-(--workspace-rail-width) shrink-0 flex-col text-sidebar-foreground"
          >
            {/* Hidden, the sidebar peeks from the window's left edge. */}
            {sidebarOpen || settingsRoute ? null : (
              <div
                aria-hidden
                onMouseEnter={() => sidebarPeek.hover(true)}
                onMouseLeave={() => sidebarPeek.hover(false)}
                onDragEnter={() => sidebarPeek.hover(true)}
                className="no-drag absolute inset-y-0 left-0 z-30 w-1"
              />
            )}
            <div className="h-(--workspace-topbar-height) shrink-0" />
            <ModuleRail
              mode={composeOpen ? "mail" : mode}
              accounts={accounts}
              settingsOpen={settingsRoute !== null}
              onMode={(next) => {
                // Full view, even under Settings: the module, not the page, when it comes back.
                if (browserFull) showHome();
                h.switchMode(next);
              }}
              onOpenSettings={() => h.openSettings()}
            />
          </div>
          {/* The frame's width round the cards (the right edge is the last
              card's own gap), so they float with every corner rounded. */}
          <div className="relative isolate flex min-w-0 flex-1 pb-(--workspace-frame-inset) pl-1">
            {/* Inside the frame's stacking: what floats over a page (the agent's window, resize
                handles, the cards' edges) stays over it. */}
            {features.browser ? <PageHost /> : null}
            <div
              data-mail-workspace=""
              className={cn(
                "relative flex min-h-0 min-w-0 flex-1 flex-col",
                fullView && !homeShown && "hidden",
              )}
            >
              {homeShown && full ? (
                <BrowserTabStrip
                  full={full}
                  onClose={(id) => closePageRef.current(id)}
                  onFullView={setFullView}
                  controlSlot={!calendarPanelVisible}
                  agentChat={agentChat}
                />
              ) : null}
              <div className="relative flex min-h-0 min-w-0 flex-1">
                {peeking ? (
                  <SidebarPeekCard width={sidebarWidth} onHover={sidebarPeek.hover}>
                    {sidebar}
                  </SidebarPeekCard>
                ) : null}
                {/* Hidden, the sidebar peeks from the window's left edge. */}
                {sidebarOpen || settingsRoute ? null : (
                  <div
                    aria-hidden
                    onMouseEnter={() => sidebarPeek.hover(true)}
                    onMouseLeave={() => sidebarPeek.hover(false)}
                    onDragEnter={() => sidebarPeek.hover(true)}
                    className="absolute inset-y-0 -left-1 z-30 w-3"
                  />
                )}
                {/* Kept mounted while closed, so opening it only slides (but not twice: the peek
                  has its own). Settings' isn't: its search shortcut would act while hidden. */}
                {peeking || (settingsRoute && !settingsSidebarPresent) ? null : (
                  <>
                    <div
                      ref={sidebarFrameRef}
                      inert={!sidebarOpen}
                      style={{ width: sidebarOpen ? sidebarWidth : 0 }}
                      className={cn(
                        PANE_FRAME,
                        "-mb-(--workspace-frame-inset)",
                        sidebarOpen && "[[data-panel-animations=true]_&]:starting:w-0!",
                        !sidebarOpen && "pointer-events-none",
                      )}
                    >
                      <div
                        ref={sidebarPaneRef}
                        style={{ width: sidebarWidth }}
                        // Its empty space moves the window; a list long enough to scroll doesn't
                        // (Base UI makes it focusable, so no-drag), or the wheel wouldn't scroll it there.
                        className={`${PANE_SIDEBAR} drag-region flex shrink-0 flex-col`}
                        data-app-sidebar=""
                      >
                        {settingsRoute ? (
                          <>
                            <SidebarTitle />
                            <Suspense fallback={null}>
                              <SettingsNav
                                pane={settingsRoute.pane}
                                onSelect={(pane, target, item) =>
                                  openSettings({ pane, target, item })
                                }
                                onBack={leaveSettings}
                              />
                            </Suspense>
                          </>
                        ) : (
                          <>
                            {/* The traffic lights and the pinned toggle sit over its band. */}
                            <div className="h-(--workspace-topbar-height) shrink-0" />
                            {sidebar}
                          </>
                        )}
                        {/* The band again, after the list: Electron doesn't clip regions to a
                            scroller, so the rows scrolled out of it would take the drag from the
                            band above. A later region wins. */}
                        <div className="drag-region absolute inset-x-0 top-0 h-(--workspace-topbar-height)" />
                      </div>
                    </div>
                    {sidebarOpen ? <PaneResizer onPointerDown={sidebarStart} /> : null}
                  </>
                )}
                <div data-main-pane="" className="relative flex min-h-0 min-w-0 flex-1">
                  {hasListTarget && !settingsRoute ? (
                    <>
                      {/* Keep the list mounted while reading in Full inbox: its
                    scroll position, selection and next-message shortcuts stay. */}
                      <div
                        ref={listPaneRef}
                        style={{ width: fullInbox ? undefined : listWidth }}
                        className={cn(
                          fullInbox ? `${PANE_LIST} min-w-0 flex-1` : `${PANE_LIST} shrink-0`,
                          joined && JOINED_LIST,
                          !listVisible && "invisible absolute inset-0",
                        )}
                        inert={!listVisible}
                        data-tour="list"
                      >
                        <MessageList
                          headerLeading={LIST_LEADING}
                          headerTrailing={LIST_TRAILING}
                          accountId={mail.listAccount ?? ""}
                          alias={mail.alias?.id}
                          labelId={selectedLabelId}
                          combined={mail.combined}
                          accountIds={accountIds}
                          accounts={accounts}
                          selectedMessageId={selectedMessageId}
                          selectedAccountId={readerAccount}
                          focusedMessageId={focusedMessageId}
                          onSelectMessage={h.handleSelectMessage}
                          onDeselect={h.closeMessage}
                          advanceRef={advanceRef}
                          onSelectionChange={setChatSelection}
                          onOpenChat={h.openChat}
                          onGlobalSearch={openSearch}
                          search={search}
                        />
                      </div>
                      {fullInbox ? null : <PaneResizer onPointerDown={listStart} joined={joined} />}
                    </>
                  ) : null}
                  <div
                    className={cn(
                      `${PANE_MAIN} min-w-0 flex-1 flex-col`,
                      joined && JOINED_MAIN,
                      showMain ? "flex" : "hidden",
                    )}
                    data-tour={showMain ? "reader" : undefined}
                  >
                    {readerOwnsBand || (ownsMain && !settingsRoute && !composeOpen)
                      ? null
                      : titleControls}
                    <div className="flex min-h-0 flex-1 flex-col">
                      <Suspense fallback={null}>
                        {settingsRoute ? (
                          <SettingsPage route={settingsRoute} onNavigate={openSettings} />
                        ) : composeOpen && composeAccountId ? (
                          <NewMessageView
                            key={mailtoSeq}
                            accounts={accounts}
                            defaultAccountId={composeAccountId}
                            defaultAddress={mail.composeAddress}
                            onClose={closeCompose}
                            prefill={mailtoPrefill ?? undefined}
                          />
                        ) : workspace ? (
                          <workspace.Main
                            location={selectedLabelId}
                            item={workspaceItem}
                            go={goInWorkspace}
                            titleLeading={sidebarOpen ? null : titlebarInset}
                            titleTrailing={titleTrailing}
                          />
                        ) : isBrowserModule ? (
                          <BrowserMain
                            location={selectedLabelId}
                            item={browserItem}
                            go={goInWorkspace}
                            titleLeading={sidebarOpen ? null : titlebarInset}
                            titleTrailing={titleTrailing}
                            closeTabRef={browserModuleCloseTabRef}
                          />
                        ) : isCalendar ? (
                          <CalendarView
                            mode={selectedLabelId as CalendarMode}
                            titleLeading={sidebarOpen ? null : titlebarInset}
                            titleTrailing={titleTrailing}
                            onMode={(mode) => go({ label: mode }, true)}
                          />
                        ) : isChats ? (
                          selectedLabelId === SCHEDULED_TASKS ? (
                            <ScheduledTasksView
                              taskKey={mailLoc?.messageId ?? null}
                              onOpenTask={(key) => go({ messageId: key })}
                              titleLeading={sidebarOpen ? null : titlebarInset}
                              titleTrailing={titleTrailing}
                              onSelectChat={(id) => go({ label: id }, true)}
                            />
                          ) : selectedLabelId !== NEW_CHAT ? (
                            <ChatWorkspace
                              chatId={selectedLabelId}
                              titleLeading={sidebarOpen ? null : titlebarInset}
                              titleTrailing={titleTrailing}
                              inputRef={chatInputRef}
                              closeTabRef={closeWorkspaceTabRef}
                              panelRef={chatPanelRef}
                              onPanelOpen={setChatPanelOpen}
                              onNavigate={openChatChange}
                              onSelectChat={(id) => go({ label: id }, true)}
                              onOpenTask={(key) => go({ label: SCHEDULED_TASKS, messageId: key })}
                            />
                          ) : null
                        ) : readerAccount ? (
                          showMain ? (
                            renderReader()
                          ) : null
                        ) : (
                          <div className="flex h-full items-center justify-center">
                            {accountsQuery.data?.length && !mailboxes.tabs.length ? (
                              <EmptyState
                                title="No mailboxes"
                                description="Mail is turned off for each of your accounts."
                                actions={
                                  <Button
                                    size="sm"
                                    onClick={() => openSettings({ pane: "accounts" })}
                                  >
                                    Open Accounts
                                  </Button>
                                }
                              />
                            ) : (
                              <EmptyState
                                title="No account selected"
                                description="Select a mailbox from the sidebar."
                              />
                            )}
                          </div>
                        )}
                      </Suspense>
                    </div>
                  </div>
                </div>
              </div>
            </div>
            {browserPresent && !isBrowserModule ? (
              <>
                {browserVisible && !fullView ? <PaneResizer onPointerDown={browserStart} /> : null}
                <div
                  ref={browserFrameRef}
                  data-page-clip=""
                  style={{ width: fullView ? undefined : browserVisible ? browserWidth : 0 }}
                  className={cn(
                    PANE_FRAME,
                    fullView && "min-w-0 flex-1",
                    homeShown && "hidden",
                    browserVisible && "[[data-panel-animations=true]_&]:starting:w-0!",
                    !browserVisible && "pointer-events-none",
                  )}
                >
                  <div
                    ref={browserPaneRef}
                    style={{ width: fullView ? "100%" : browserWidth }}
                    className={cn(PANE_BROWSER, "shrink-0")}
                  >
                    <BrowserPanel
                      visible={browserVisible}
                      closeTabRef={closeBrowserTabRef}
                      onClosePanel={closeBrowser}
                      controlSlot={!calendarPanelVisible}
                      full={full}
                      onFullView={setFullView}
                      agentChat={agentChat}
                      onOpenInBrowser={browserModuleOn ? openInBrowserModule : undefined}
                    />
                  </div>
                </div>
              </>
            ) : null}
            {calendarPanelPresent ? (
              <>
                {calendarPanelVisible ? <PaneResizer onPointerDown={calendarStart} /> : null}
                <div
                  ref={calendarFrameRef}
                  style={{ width: calendarPanelVisible ? calendarWidth : 0 }}
                  className={cn(
                    PANE_FRAME,
                    // Drawn from the window's edge as it slides: its title never passes under the toggles.
                    "justify-end",
                    calendarPanelVisible && "[[data-panel-animations=true]_&]:starting:w-0!",
                    !calendarPanelVisible && "pointer-events-none",
                  )}
                >
                  <div
                    ref={calendarPaneRef}
                    style={{ width: calendarWidth }}
                    className={cn(PANE_BROWSER, "shrink-0")}
                  >
                    <Suspense fallback={null}>
                      <CalendarPanel
                        onOpen={(event) => {
                          if (!isCalendar || composeOpen) switchMode("calendar");
                          useCalendar.getState().show(event);
                        }}
                      />
                    </Suspense>
                  </div>
                </div>
              </>
            ) : null}
            {/* The agent's small window, in its corner button's place (over the browser too). */}
            {chatWindowPresent ? (
              <Suspense fallback={null}>
                <ChatWindow
                  animationMs={panelAnimationsActive ? panelAnimationDurationMs : 0}
                  closing={!chatWindowShown}
                  context={mailChatContext}
                  onClearQuote={() => setPendingQuote(null)}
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
                  onOpenAgents={() => switchMode("agent")}
                  inputRef={chatInputRef}
                />
              </Suspense>
            ) : null}
            {agentCornerShown && !chatWindowPresent ? <AgentCorner onOpen={toggleChat} /> : null}
          </div>
        </div>
      </div>

      {/* Pinned titlebar toggles (T3 Code): same window spot whatever the panes do. */}
      <SidebarControl
        sidebarOpen={sidebarOpen}
        historyAtSidebarEdge={sidebarOpen && !fullView}
        onToggleSidebar={toggleSidebar}
        onHover={sidebarOpen || settingsRoute ? undefined : sidebarPeek.hover}
      />
      {panelControls > 0 ? (
        <PanelControls
          calendar={
            hasCalendars && !isChats
              ? { open: calendarPanelVisible, onToggle: toggleCalendarPanel }
              : undefined
          }
          browser={
            features.browser && !isChats && !isBrowserModule
              ? { open: browserVisible, onToggle: toggleBrowser }
              : undefined
          }
          chatPanel={
            features.browser && isChats
              ? { open: chatPanelOpen, onToggle: toggleBrowser }
              : undefined
          }
        />
      ) : null}

      {tourRequested && initialized ? (
        <Suspense fallback={null}>
          <Tour
            actions={{
              agentOpen: chatWindowOpen,
              setAgentOpen: (open) => (open ? openChat() : closeChat()),
              openMessage: () => {
                if (selectedMessageId) return;
                const row =
                  document.querySelector<HTMLElement>(
                    "[data-message-row]:not([data-draft]):not([data-unread])",
                  ) ?? document.querySelector<HTMLElement>("[data-message-row]:not([data-draft])");
                row?.click();
              },
            }}
            onClose={endTour}
          />
        </Suspense>
      ) : null}

      <UndoCommands />
      <ExtensionDialogs />

      {paletteOpen && accounts.length > 0 ? (
        <CommandPalette
          open={paletteOpen}
          onOpenChange={setPaletteOpen}
          accounts={accounts}
          tabs={mailboxes.tabs}
          selectedAccountId={effectiveSpaceId}
          onOpenMessage={handlePaletteOpenMessage}
          onSearchMail={openSearch}
          onSelectAccount={handleSelectAccount}
          onOpenChat={openWorkspace}
          onNewChat={startNewChat}
          onToggleBrowser={toggleBrowser}
          onToggleCalendarPanel={hasCalendars ? toggleCalendarPanel : undefined}
          onCompose={() => openCompose()}
          onOpenSettings={(pane) => openSettings({ pane })}
          onNewCustomMailbox={() => openSettings({ pane: "mail", item: "new" })}
          onToggleChat={toggleChat}
          onToggleSidebar={toggleSidebar}
          onSync={syncNow}
        />
      ) : null}
    </>
  );
}
