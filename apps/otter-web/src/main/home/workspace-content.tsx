import type { RefObject } from "react";
import { TitlebarInset, TitleTrailing } from "../shell/top-bar";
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

  const { active, goInWorkspace } = modules;
  const props = {
    location: mail.selectedLabelId,
    item: mailLoc?.messageId ?? null,
    go: goInWorkspace,
    titleLeading: panels.sidebarOpen ? null : <TitlebarInset />,
    titleTrailing: <TitleTrailing showPanelToggle={panels.showPanelToggle} />,
  };
  if (active?.workspace) return <active.workspace.Main key={active.id} {...props} />;
  const Main = active?.shell?.Main;
  if (!Main) return null;
  return (
    <Main
      {...props}
      browser={browser}
      closeTabs={closeTabs}
      chatInputRef={chatInputRef}
      onNavigate={mail.links.openChatChange}
    />
  );
}
