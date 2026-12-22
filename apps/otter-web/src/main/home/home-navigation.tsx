import type { ReactNode } from "react";
import type { MailAccount } from "@otter/extension-mail/client/types";
import { ModuleNavigation } from "../shell/app-sidebar";
import { SidebarPeekEdge } from "./sidebar-peek";
import type { HomeModules } from "./use-modules";
import type { HomePanels } from "./use-panels";
import type { HomeRoutes } from "./use-routes";

export function HomeNavigation({
  panels,
  modules,
  settings: { settingsRoute, openSettings },
  accounts,
}: {
  panels: HomePanels;
  modules: HomeModules;
  settings: HomeRoutes["settings"];
  accounts: MailAccount[];
}) {
  const { browser } = panels;
  const workspaceName = settingsRoute ? "Settings" : (modules.active?.manifest.title ?? "Mail");
  return (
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
}

export function NavigationRail({
  onHoverEdge,
  children,
}: {
  onHoverEdge?: (inside: boolean) => void;
  children: ReactNode;
}) {
  return (
    <div
      data-app-sidebar=""
      className="drag-region relative flex w-(--workspace-rail-width) shrink-0 flex-col text-sidebar-foreground"
    >
      {onHoverEdge ? <SidebarPeekEdge onHover={onHoverEdge} rail /> : null}
      <div className="h-(--workspace-topbar-height) shrink-0" />
      {children}
    </div>
  );
}
