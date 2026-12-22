import type { ReactNode } from "react";
import { cn } from "@otter/ui/lib/utils";
import { BrowserTabStrip } from "@otter/extension-browser/ui/browser-tab-strip";
import { closePageRef } from "@otter/extension-browser/ui/store";
import { BrowserSplit, fullBrowserView } from "./companion-panes";
import type { HomeAgent } from "./use-agent";
import type { CloseTabs } from "./use-commands";
import type { HomeModules } from "./use-modules";
import type { HomePanels } from "./use-panels";

export function BrowserFrame({
  modules,
  panels,
  agentChat,
  closeTabRef,
  children,
}: {
  modules: HomeModules;
  panels: HomePanels;
  agentChat: HomeAgent["agentChat"];
  closeTabRef: CloseTabs["browser"];
  children: ReactNode;
}) {
  const { browser } = panels;
  const full = fullBrowserView(modules, browser);
  const coversWorkspace = browser.fullView && !browser.homeShown;
  return (
    <div className={cn("relative flex min-w-0 flex-1", full && "flex-col")}>
      {full ? (
        <BrowserTabStrip
          full={full}
          onOpenInBrowser={modules.browserModuleOn ? browser.openInBrowserModule : undefined}
          onClose={(id) => closePageRef.current(id)}
          onFullView={browser.setFullView}
          controlSlot={!panels.panel}
          agentChat={agentChat}
        />
      ) : null}
      <div
        data-mail-workspace=""
        data-under-tabs={full?.homeShown ? "" : undefined}
        inert={coversWorkspace}
        className={cn("relative flex min-h-0 min-w-0 flex-1", coversWorkspace && "hidden")}
      >
        {children}
      </div>
      <BrowserSplit
        modules={modules}
        browser={browser}
        panels={panels}
        full={full}
        agentChat={agentChat}
        closeTabRef={closeTabRef}
      />
    </div>
  );
}
