import { Suspense } from "react";
import { useHandlers } from "@otter/client/use-latest";
import { AppSidebar, MenuFooter } from "../shell/app-sidebar";
import { SidebarTitle } from "../shell/top-bar";
import { usePanelPresence } from "../panel-animations";
import { SettingsNav } from "./preload";
import { PaneFrame } from "./pane-frame";
import { PaneResizer } from "./panes";
import { SidebarPeekCard, SidebarPeekEdge, type SidebarPeek } from "./sidebar-peek";
import type { HomePanels } from "./use-panels";
import type { HomeRoutes } from "./use-routes";
import type { HomeModules } from "./use-modules";
import type { MailWorkspace } from "./use-mail-workspace";

export function SidebarPane({
  panels,
  peek,
  routes,
  modules,
  mail,
  onNewChat,
}: {
  panels: HomePanels;
  peek: SidebarPeek;
  routes: HomeRoutes;
  modules: HomeModules;
  mail: MailWorkspace;
  onNewChat: () => void;
}) {
  const {
    sidebarOpen,
    panes: { sidebar: pane },
    animation,
  } = panels;
  const {
    settings: { settingsRoute, openSettings },
    leaveSettings,
    go,
  } = routes;
  const { active, goInWorkspace, mode } = modules;
  const { mailboxes, selectedLabelId, commands } = mail;
  const { selectChat, search } = useHandlers({
    selectChat: (id: string) => go({ label: id }, true),
    search: () => mail.openSearch(),
  });
  const settingsPresent = usePanelPresence(sidebarOpen, animation.active, animation.durationMs);
  const canPeek = !sidebarOpen && !settingsRoute;
  const peeking = canPeek && peek.open;
  const footer =
    panels.navigation === "menu" ? (
      <MenuFooter selected={!!settingsRoute} onOpen={() => openSettings({})} />
    ) : null;
  const sidebar = (
    <AppSidebar
      footer={sidebarOpen || peeking ? footer : null}
      accounts={mailboxes.accounts}
      tabs={mailboxes.tabs}
      mode={mode}
      spaceId={mail.effectiveSpaceId}
      labelId={selectedLabelId}
      active={active}
      item={routes.mailLoc?.messageId ?? null}
      go={goInWorkspace}
      composing={routes.compose.composeOpen}
      searching={!!mail.search}
      onGo={commands.goToSpace}
      onMoveMailbox={mailboxes.move}
      onSelectChat={selectChat}
      onNewChat={onNewChat}
      onCompose={commands.composeFromSidebar}
      onSearch={search}
      onOpenSettings={(pane, item) => openSettings({ pane, item })}
    />
  );
  return (
    <div className="sidebar-slide flex shrink-0 [transition-property:margin-right] [[data-sidebar-open=false]_&]:mr-(--workspace-sidebar-gap)">
      {footer && !sidebarOpen && !peeking ? (
        <div className="absolute bottom-2 start-2 z-20 rounded-2xl bg-sidebar-surface shadow-sm">
          {footer}
        </div>
      ) : null}
      {peeking ? (
        <SidebarPeekCard width={pane.width} onHover={peek.hover}>
          {sidebar}
        </SidebarPeekCard>
      ) : null}
      {canPeek ? <SidebarPeekEdge onHover={peek.hover} /> : null}
      {/* The sidebar stays mounted for sliding. The peek owns its copy, and Settings owns a search shortcut. */}
      {peeking || (settingsRoute && !settingsPresent) ? null : (
        <>
          <PaneFrame kind="sidebar" pane={pane} visible={sidebarOpen}>
            {settingsRoute ? (
              <>
                <SidebarTitle />
                <Suspense fallback={null}>
                  <SettingsNav
                    pane={settingsRoute.pane}
                    onSelect={(pane, target, item) => openSettings({ pane, target, item })}
                    onBack={leaveSettings}
                  />
                </Suspense>
                {footer && sidebarOpen ? (
                  <div className="mx-(--sidebar-content-inset) mb-(--workspace-gap) shrink-0 empty:hidden">
                    {footer}
                  </div>
                ) : null}
              </>
            ) : (
              <>
                {/* The traffic lights and the pinned toggle sit over its band. */}
                <div className="h-(--workspace-card-top) shrink-0 web:[[data-navigation=rail]_&]:h-1" />
                {sidebar}
              </>
            )}
            {/* Electron doesn't clip drag regions to a scroller. A later region wins over scrolled rows. */}
            <div className="drag-region absolute inset-x-0 top-0 h-(--workspace-card-top) web:hidden" />
          </PaneFrame>
          {sidebarOpen ? <PaneResizer pane={pane} /> : null}
        </>
      )}
    </div>
  );
}
