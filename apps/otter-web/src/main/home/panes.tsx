import { WORKSPACE_GAP } from "@otter/ui/lib/workspace";
import { useState, useSyncExternalStore } from "react";
import { useHandlers } from "@otter/client/use-latest";
import { useMailLayout } from "../theme/interface-settings";
import { cn } from "@otter/ui/lib/utils";
import {
  RAIL_SIZE,
  browserSplitWidth,
  canSplitBrowser,
  mailLayoutFor,
  paneLimits,
  panelRoom,
  type Pane,
  type Panel,
} from "./layout";

import { useStoredWidth } from "./use-pane-width";

function onWindowResize(listener: () => void): () => void {
  // A width transition on every resize would leave the frame trailing its content.
  let timer: number | undefined;
  const end = () => {
    timer = undefined;
    document.documentElement.removeAttribute("data-window-resizing");
  };
  const resize = () => {
    if (timer === undefined) document.documentElement.setAttribute("data-window-resizing", "");
    else window.clearTimeout(timer);
    timer = window.setTimeout(end, 100);
    listener();
  };
  window.addEventListener("resize", resize);
  return () => {
    window.removeEventListener("resize", resize);
    window.clearTimeout(timer);
    end();
  };
}

export function PaneResizer({
  pane,
  joined,
}: {
  pane: ReturnType<typeof useStoredWidth>;
  /** Between the panes of one panel: its line is the panel's, below the titlebar. */
  joined?: boolean;
}) {
  return (
    <div className="relative z-20 w-0 shrink-0">
      <div
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label={`Resize ${pane.name}`}
        aria-valuemin={pane.min}
        aria-valuemax={pane.cap}
        aria-valuenow={pane.width}
        onKeyDown={pane.resizeWithKeys}
        onPointerDown={pane.start}
        className={cn(
          "no-drag group absolute inset-y-0 flex cursor-col-resize justify-center outline-none focus-visible:bg-focus-ring",
          joined
            ? "top-(--workspace-card-top) -left-[2.5px] w-1"
            : "-left-(--workspace-gap) w-(--workspace-gap)",
        )}
      >
        <div className="w-px group-hover:bg-input" />
      </div>
    </div>
  );
}

type OpenPanes = {
  rail?: number;
  leftWindowControls?: boolean;
  namedMenu?: boolean;
  sidebarOpen: boolean;
  panel: Panel | null;
  browserVisible: boolean;
  ownsMain: boolean;
};

export function useHomePanes({
  rail = RAIL_SIZE,
  leftWindowControls,
  namedMenu,
  sidebarOpen,
  panel,
  browserVisible,
  ownsMain,
}: OpenPanes) {
  const setting = useMailLayout();
  const windowWidth = useSyncExternalStore(onWindowResize, () => window.innerWidth);
  // Paint widths directly. Only crossing a layout boundary needs a React render.
  const [drag, setDrag] = useState<{
    canSplit: boolean;
    mailLayout: "full" | "split";
    browserWidth: number;
  } | null>(null);
  const { onDrag } = useHandlers({
    onDrag(pane: Pane, width: number | null) {
      const frame = browser.frameRef.current;
      const page = browser.paneRef.current;
      if (width === null) {
        if (pane !== "browser" && frame && page) {
          frame.style.transitionProperty = "";
          if (browserVisible && canSplit)
            frame.style.width = page.style.width = `${browser.width}px`;
        }
        setDrag(null);
        return;
      }
      const next = { ...widths, [pane]: width };
      let split = canSplit;
      if (browserVisible && pane !== "browser") {
        const used = pane === "list" && !occupied.list ? occupied : { ...occupied, [pane]: width };
        split = canSplitBrowser(windowWidth, used);
        next.browser = split
          ? browser.widthFor(panelRoom(windowWidth, used), browserSplitWidth(windowWidth, used))
          : 0;
        if (frame && page) {
          frame.style.transitionProperty = "none";
          if (split && canSplit) frame.style.width = page.style.width = `${next.browser}px`;
        }
      }
      const layout = mailLayoutFor(setting, windowWidth, next);
      if (layout !== mailLayout || split !== canSplit)
        setDrag({ canSplit: split, mailLayout: layout, browserWidth: next.browser });
    },
  });
  // Keep the title bar controls clear of the pane content, even with a narrow saved width.
  const menuOnMac = !rail && leftWindowControls;
  const sidebar = useStoredWidth("sidebar", onDrag, {
    min: menuOnMac ? (namedMenu ? 240 : 226) : undefined,
  });
  const sidebarFits =
    !panel || panelRoom(windowWidth, { rail, sidebar: sidebar.width }) >= paneLimits[panel].min;
  const showSidebar = sidebarOpen && sidebarFits;
  const list = useStoredWidth("list", onDrag, {
    min:
      !showSidebar && (menuOnMac || namedMenu) ? (menuOnMac && namedMenu ? 468 : 384) : undefined,
  });
  const left = showSidebar ? sidebar.width : WORKSPACE_GAP;
  const room = panelRoom(windowWidth, { rail, sidebar: left });
  const panels = {
    agent: useStoredWidth("agent", onDrag, { room }),
    calendar: useStoredWidth("calendar", onDrag, { room }),
  };
  const sides = { rail, sidebar: left, ...(panel && { [panel]: panels[panel].width }) };
  const occupied = { ...sides, list: setting === "split" && !ownsMain ? list.width : 0 };
  const canSplit = drag?.canSplit ?? canSplitBrowser(windowWidth, occupied);
  const storedBrowser = useStoredWidth("browser", onDrag, {
    room: panelRoom(windowWidth, occupied),
    preferred: browserSplitWidth(windowWidth, occupied),
  });
  const browser = drag?.browserWidth
    ? { ...storedBrowser, width: drag.browserWidth }
    : storedBrowser;
  const widths = {
    ...sides,
    list: list.width,
    browser: browserVisible && canSplit ? browser.width : 0,
  };
  const mailLayout = drag?.mailLayout ?? mailLayoutFor(setting, windowWidth, widths);

  return {
    rail,
    sidebar,
    sidebarFits,
    canSplit,
    list,
    browser,
    ...panels,
    mailLayout,
    fullInbox: mailLayout === "full" && !ownsMain,
  };
}
