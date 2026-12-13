import { useLatest } from "@otter/client/use-latest";
import {
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useMailLayout } from "../theme/interface-settings";
import { cn } from "@otter/ui/lib/utils";
import { mailLayoutFor, panelRoom, type Pane } from "./layout";

import { useStoredWidth } from "./use-pane-width";

const BROWSER_OPEN_WIDTH = 720;
function onWindowResize(listener: () => void): () => void {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
}

export function PaneResizer({
  onPointerDown,
  joined,
}: {
  onPointerDown: (e: ReactPointerEvent) => void;
  /** Between the panes of one panel: its line is the panel's, below the titlebar. */
  joined?: boolean;
}) {
  return (
    <div className="relative z-20 w-0 shrink-0" aria-hidden>
      <div
        onPointerDown={onPointerDown}
        className={cn(
          "no-drag group absolute inset-y-0 -left-1 flex w-1 cursor-col-resize justify-center",
          joined && "top-(--workspace-card-top) -left-[2.5px]",
        )}
      >
        <div className="w-px group-hover:bg-input" />
      </div>
    </div>
  );
}

type OpenPanes = {
  sidebarOpen: boolean;
  calendarPanelVisible: boolean;
  browserVisible: boolean;
  ownsMain: boolean;
};

export function useHomePanes({
  sidebarOpen,
  calendarPanelVisible,
  browserVisible,
  ownsMain,
}: OpenPanes) {
  const setting = useMailLayout();
  const windowWidth = useSyncExternalStore(onWindowResize, () => window.innerWidth);
  // Dragging updates the DOM every frame. Re-render only when Auto switches layouts.
  const [dragLayout, setDragLayout] = useState<"full" | "split" | null>(null);
  const layoutRef = useRef<(pane: Pane, width: number) => "full" | "split">(() => "split");
  const onDrag = (pane: Pane, width: number | null) => {
    if (setting === "auto") setDragLayout(width === null ? null : layoutRef.current(pane, width));
  };
  const sidebar = useStoredWidth("sidebar", onDrag);
  const list = useStoredWidth("list", onDrag);
  const left = sidebarOpen ? sidebar.width : 0;
  const calendar = useStoredWidth("calendar", onDrag, panelRoom(windowWidth, { sidebar: left }));
  const sides = { sidebar: left, calendar: calendarPanelVisible ? calendar.width : 0 };
  // In Auto a drag can take the list's space. Opening the panel still leaves room for it.
  const browserRoom = (withList: boolean) =>
    panelRoom(windowWidth, { ...sides, list: withList && !ownsMain ? list.width : 0 });
  const browser = useStoredWidth("browser", onDrag, browserRoom(setting === "split"));
  const widths = { ...sides, list: list.width, browser: browserVisible ? browser.width : 0 };
  useLayoutEffect(() => {
    layoutRef.current = (pane, width) =>
      mailLayoutFor(setting, windowWidth, { ...widths, [pane]: width });
  });
  const mailLayout = dragLayout ?? mailLayoutFor(setting, windowWidth, widths);
  const openRoom = useLatest(browserRoom(setting !== "full"));
  const { widen } = browser;
  useEffect(() => {
    if (browserVisible) widen(Math.min(BROWSER_OPEN_WIDTH, openRoom.current));
  }, [browserVisible, widen, openRoom]);

  return {
    sidebar,
    list,
    browser,
    calendar,
    mailLayout,
    fullInbox: mailLayout === "full" && !ownsMain,
  };
}
