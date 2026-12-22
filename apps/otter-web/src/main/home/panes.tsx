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

import { useStoredWidth, type DragPane } from "./use-pane-width";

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

function widthsClearOfTitlebar(controlsOverContent: boolean, namedMenu = false) {
  if (controlsOverContent)
    return namedMenu
      ? { sidebar: 240, listWithoutSidebar: 468 }
      : { sidebar: 226, listWithoutSidebar: 384 };
  return { sidebar: undefined, listWithoutSidebar: namedMenu ? 384 : undefined };
}

function useLeftPanes(
  { leftWindowControls = false, namedMenu, sidebarOpen, panel }: OpenPanes,
  rail: number,
  windowWidth: number,
  onDrag: DragPane,
) {
  const min = widthsClearOfTitlebar(!rail && leftWindowControls, namedMenu);
  const sidebar = useStoredWidth("sidebar", onDrag, { min: min.sidebar });
  const sidebarFits =
    !panel || panelRoom(windowWidth, { rail, sidebar: sidebar.width }) >= paneLimits[panel].min;
  const showSidebar = sidebarOpen && sidebarFits;
  const list = useStoredWidth("list", onDrag, {
    min: showSidebar ? undefined : min.listWithoutSidebar,
  });
  return { sidebar, sidebarFits, list, leftWidth: showSidebar ? sidebar.width : WORKSPACE_GAP };
}

type PaneDrag = { canSplit: boolean; mailLayout: "full" | "split"; browserWidth: number };

export function useHomePanes(open: OpenPanes) {
  const { rail = RAIL_SIZE, panel, browserVisible, ownsMain } = open;
  const setting = useMailLayout();
  const windowWidth = useSyncExternalStore(onWindowResize, () => window.innerWidth);
  const [dragPastBoundary, setDragPastBoundary] = useState<PaneDrag | null>(null);

  const paintBrowser = (transitionProperty: string, width: number | null) => {
    const frame = browser.frameRef.current;
    const page = browser.paneRef.current;
    if (!frame || !page) return;
    frame.style.transitionProperty = transitionProperty;
    if (width !== null) frame.style.width = page.style.width = `${width}px`;
  };
  const refitBrowserBeside = (pane: Pane, width: number) => {
    const used = pane === "list" && !occupied.list ? occupied : { ...occupied, [pane]: width };
    const splits = canSplitBrowser(windowWidth, used);
    const browserWidth = splits
      ? browser.widthFor(panelRoom(windowWidth, used), browserSplitWidth(windowWidth, used))
      : 0;
    paintBrowser("none", splits && canSplit ? browserWidth : null);
    return { splits, browserWidth };
  };
  const { onDrag } = useHandlers({
    onDrag(pane: Pane, width: number | null) {
      if (width === null) {
        if (pane !== "browser") paintBrowser("", browserVisible && canSplit ? browser.width : null);
        setDragPastBoundary(null);
        return;
      }
      const next = { ...widths, [pane]: width };
      const { splits, browserWidth } =
        browserVisible && pane !== "browser"
          ? refitBrowserBeside(pane, width)
          : { splits: canSplit, browserWidth: next.browser };
      const layout = mailLayoutFor(setting, windowWidth, { ...next, browser: browserWidth });
      if (layout !== mailLayout || splits !== canSplit)
        setDragPastBoundary({ canSplit: splits, mailLayout: layout, browserWidth });
    },
  });

  const { sidebar, sidebarFits, list, leftWidth } = useLeftPanes(open, rail, windowWidth, onDrag);
  const room = panelRoom(windowWidth, { rail, sidebar: leftWidth });
  const panels = {
    agent: useStoredWidth("agent", onDrag, { room }),
    calendar: useStoredWidth("calendar", onDrag, { room }),
  };
  const sides = { rail, sidebar: leftWidth, ...(panel && { [panel]: panels[panel].width }) };
  const occupied = { ...sides, list: setting === "split" && !ownsMain ? list.width : 0 };
  const canSplit = dragPastBoundary?.canSplit ?? canSplitBrowser(windowWidth, occupied);
  const storedBrowser = useStoredWidth("browser", onDrag, {
    room: panelRoom(windowWidth, occupied),
    preferred: browserSplitWidth(windowWidth, occupied),
  });
  const browser = dragPastBoundary?.browserWidth
    ? { ...storedBrowser, width: dragPastBoundary.browserWidth }
    : storedBrowser;
  const widths = {
    ...sides,
    list: list.width,
    browser: browserVisible && canSplit ? browser.width : 0,
  };
  const mailLayout = dragPastBoundary?.mailLayout ?? mailLayoutFor(setting, windowWidth, widths);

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
