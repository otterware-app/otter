import { useEffect, useLayoutEffect, useRef, type MutableRefObject } from "react";
import { useLatest } from "@otter/client/use-latest";
import { TitleBar } from "@otter/ui/components/title-bar";

import type {
  WorkspaceMainProps,
  WorkspaceProps,
} from "@otter/otter-web/extension-kit/extensions/types";
import { BrowserStart } from "./browser-start";
import { PageSlot } from "./page-host";
import { selectTab, useBrowser } from "./store";
import { closeActiveBrowserTab } from "./tab-actions";

function useBrowserRoute({ location, item, go }: WorkspaceProps) {
  const tabs = useBrowser((s) => s.tabs);
  const activeId = useBrowser((s) => s.activeId);
  const address = location === "tab" ? item : undefined;
  const routeTab = address ? tabs.find((t) => t.id === address) : undefined;
  const activeTab = routeTab ?? tabs.find((t) => t.id === activeId) ?? null;
  const goRef = useLatest(go);
  const routeId = routeTab?.id;
  const previous = useRef<{ address?: string | null; activeId: string | null } | null>(null);
  useEffect(() => {
    const prior = previous.current;
    if (prior && prior.activeId === activeId && prior.address === address) return;
    previous.current = { address, activeId };
    // A new address selects a page. An external selection or a closed page updates the address.
    if (routeId && prior?.address !== address) {
      if (routeId !== activeId) selectTab(routeId);
      return;
    }
    if (address === undefined && (!activeId || activeId === prior?.activeId)) return;
    if (routeId === activeId) return;
    goRef.current(activeId ? { location: "tab", item: activeId } : { location: "home" }, true);
  }, [activeId, routeId, address, goRef]);
  return activeTab;
}

export function BrowserMain({
  location,
  item,
  go,
  titleLeading,
  titleTrailing,
  closeTabRef,
}: WorkspaceMainProps & {
  /** Where ⌘W asks the module to close its tab. */
  closeTabRef?: MutableRefObject<(() => boolean) | null>;
}) {
  const toolbar = useRef<HTMLDivElement>(null);
  const activeTab = useBrowserRoute({ location, item, go });
  useLayoutEffect(() => {
    if (!closeTabRef) return;
    closeTabRef.current = closeActiveBrowserTab;
    return () => {
      closeTabRef.current = null;
    };
  }, [closeTabRef]);

  const blank = activeTab && !activeTab.url ? activeTab : null;
  const page = activeTab && activeTab.url ? activeTab : null;

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <TitleBar leading={titleLeading} trailing={titleTrailing}>
        {page ? (
          <div ref={toolbar} className="min-w-0 flex-1" />
        ) : (
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {blank ? "New tab" : "Browser"}
          </span>
        )}
      </TitleBar>
      {page ? (
        <PageSlot
          tabId={page.id}
          toolbarRef={toolbar}
          className="rounded-(--workspace-pane-radius)"
        />
      ) : (
        <BrowserStart key={blank?.id ?? "none"} blank={blank} go={go} />
      )}
    </div>
  );
}
