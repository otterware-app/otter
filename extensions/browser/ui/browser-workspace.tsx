import { useEffect, useLayoutEffect, useRef, type MutableRefObject } from "react";
import { PinIcon, PinOffIcon, PlusIcon } from "lucide-react";
import { BrowserTabIcon } from "./browser-view";
import { PageSlot } from "./page-host";
import { newTab, selectTab, togglePinTab, useBrowser } from "./store";
import { useLatest } from "@otter/client/use-latest";
import { IconButton } from "@otter/ui/components/button";
import { HintTooltip } from "@otter/ui/components/tooltip";

import type {
  WorkspaceMainProps,
  WorkspaceProps,
} from "@otter/otter-web/extension-kit/extensions/types";
import { ShortcutText } from "@otter/otter-web/extension-kit/keybindings/store";
import { BookmarkButton } from "./bookmark-controls";
import { BrowserStart } from "./browser-start";
import { closeActiveBrowserTab, tabTitle } from "./tab-actions";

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
  const canPin = page !== null && !page.chatId;

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        data-toolbar=""
        className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-2 px-4"
      >
        {titleLeading}
        {page ? (
          <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
            <BrowserTabIcon tab={page} />
          </span>
        ) : null}
        <span className="min-w-0 truncate text-sm font-medium text-foreground">
          {page ? tabTitle(page) : blank ? "New tab" : "Browser"}
        </span>
        <span className="min-w-0 flex-1" />
        {page ? <BookmarkButton tab={page} /> : null}
        {canPin ? (
          <HintTooltip label={page.pinned ? "Unpin tab" : "Pin tab"} side="bottom">
            <IconButton
              label={page.pinned ? "Unpin tab" : "Pin tab"}
              size="icon"
              className="no-drag shrink-0"
              onClick={() => togglePinTab(page.id)}
            >
              {page.pinned ? <PinOffIcon className="size-4" /> : <PinIcon className="size-4" />}
            </IconButton>
          </HintTooltip>
        ) : null}
        <HintTooltip label="New tab" hint={<ShortcutText command="browser.newTab" />} side="bottom">
          <IconButton
            label="New tab"
            size="icon"
            className="no-drag shrink-0"
            onClick={() => go({ location: "tab", item: newTab() })}
          >
            <PlusIcon className="size-4" />
          </IconButton>
        </HintTooltip>
        {titleTrailing}
      </div>
      {page ? (
        <PageSlot tabId={page.id} className="rounded-xl" />
      ) : (
        <BrowserStart key={blank?.id ?? "none"} blank={blank} go={go} />
      )}
    </div>
  );
}
