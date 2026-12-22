import type { CSSProperties, ReactNode } from "react";
import { PanelControls, SidebarControl } from "../shell/top-bar";
import type { HomePanels } from "./use-panels";

export function HomeFrame({
  panels,
  ownsMain,
  children,
}: {
  panels: HomePanels;
  ownsMain: boolean;
  children: ReactNode;
}) {
  const { panes, animation, navigation } = panels;
  const style = {
    "--workspace-rail-size": navigation === "menu" ? "2.5rem" : `${panes.rail}px`,
    "--panel-animation-duration": `${animation.durationMs}ms`,
    "--workspace-panel-controls": panels.panelCount,
    "--workspace-panel-extra": panels.controls.agent
      ? "calc(var(--workspace-agent-width) - var(--workspace-titlebar-control-size))"
      : "0px",
  } as CSSProperties;
  return (
    <div
      className="flex h-full flex-col bg-frame text-foreground"
      data-panel-animations={animation.active ? "true" : "false"}
      data-mail-layout={ownsMain ? "split" : panes.mailLayout}
      data-sidebar-open={panels.sidebarOpen}
      data-navigation={navigation}
      data-named-menu={panels.namedMenu || undefined}
      data-panel-toggle={panels.showPanelToggle}
      style={style}
    >
      {children}
    </div>
  );
}

export function TitlebarControls({
  panels: { sidebarOpen, toggleSidebar, browser, controls, panelCount },
  moduleMenu,
  onHoverSidebar,
}: {
  panels: HomePanels;
  moduleMenu: ReactNode;
  onHoverSidebar?: (inside: boolean) => void;
}) {
  return (
    <>
      <SidebarControl
        moduleMenu={moduleMenu}
        sidebarOpen={sidebarOpen}
        historyAtSidebarEdge={sidebarOpen && !browser.fullView}
        onToggleSidebar={toggleSidebar}
        onHover={onHoverSidebar}
      />
      {panelCount ? <PanelControls {...controls} /> : null}
    </>
  );
}
