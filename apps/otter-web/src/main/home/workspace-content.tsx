import type { RefObject } from "react";
import { BrowserMain } from "../browser/browser-workspace";
import { CalendarView } from "../calendar/calendar-view";
import type { CalendarMode } from "../calendar/dates";
import { ChatWorkspace } from "../agent/chat-workspace";
import { SCHEDULED_TASKS } from "../agent/scheduled/navigation";
import { ScheduledTasksView } from "../agent/scheduled/scheduled-tasks";
import { NEW_CHAT } from "../mail/spaces";
import { TitlebarInset, TitleTrailing } from "../mail/top-bar";
import { NewMessageView, SettingsPage } from "./preload";
import type { HomeBrowser } from "./use-browser";
import type { HomeModules } from "./use-modules";
import type { HomeRoutes } from "./use-routes";
import type { HomePanels } from "./use-panels";
import type { MailWorkspace } from "./use-mail-workspace";
import type { CloseTabs } from "./use-commands";

export function WorkspaceContent({
  routes,
  mail,
  panels,
  modules,
  browser,
  closeTabs,
  chatInputRef,
}: {
  routes: HomeRoutes;
  mail: MailWorkspace;
  panels: HomePanels;
  modules: HomeModules;
  browser: HomeBrowser;
  closeTabs: CloseTabs;
  chatInputRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const {
    settings: { settingsRoute, openSettings },
    compose: { composeOpen, closeCompose, mailtoSeq, mailtoPrefill },
    mailLoc,
    go,
  } = routes;
  if (settingsRoute) return <SettingsPage route={settingsRoute} onNavigate={openSettings} />;
  if (composeOpen && mail.composeAccountId)
    return (
      <NewMessageView
        key={mailtoSeq}
        accounts={mail.mailboxes.accounts}
        defaultAccountId={mail.composeAccountId}
        defaultAddress={mail.composeAddress}
        onClose={closeCompose}
        prefill={mailtoPrefill ?? undefined}
      />
    );

  const { workspace, workspaceItem, isBrowserModule, isCalendar, isChats, goInWorkspace } = modules;
  const location = mail.selectedLabelId;
  const titles = {
    titleLeading: panels.sidebarOpen ? null : <TitlebarInset />,
    titleTrailing: <TitleTrailing showPanelToggle={panels.showPanelToggle} />,
  };
  if (workspace)
    return (
      <workspace.Main location={location} item={workspaceItem} go={goInWorkspace} {...titles} />
    );
  if (isBrowserModule)
    return (
      <BrowserMain
        location={location}
        item={mailLoc?.messageId ?? null}
        go={goInWorkspace}
        closeTabRef={closeTabs.browserModule}
        {...titles}
      />
    );
  if (isCalendar)
    return (
      <CalendarView
        mode={location as CalendarMode}
        onMode={(mode) => go({ label: mode }, true)}
        {...titles}
      />
    );
  if (!isChats || location === NEW_CHAT) return null;
  const selectChat = (id: string) => go({ label: id }, true);
  if (location === SCHEDULED_TASKS)
    return (
      <ScheduledTasksView
        taskKey={mailLoc?.messageId ?? null}
        onOpenTask={(key) => go({ messageId: key })}
        onSelectChat={selectChat}
        {...titles}
      />
    );
  return (
    <ChatWorkspace
      chatId={location}
      inputRef={chatInputRef}
      closeTabRef={closeTabs.workspace}
      panelRef={browser.chatPanelRef}
      onPanelOpen={browser.setChatPanelOpen}
      onNavigate={mail.links.openChatChange}
      onSelectChat={selectChat}
      onOpenTask={(key) => go({ label: SCHEDULED_TASKS, messageId: key })}
      {...titles}
    />
  );
}
