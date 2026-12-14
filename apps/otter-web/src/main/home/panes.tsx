import { useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from "react";
import { useHandlers } from "@otter/client/use-latest";
import { useMailLayout } from "../theme/interface-settings";
import { cn } from "@otter/ui/lib/utils";
import {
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
  panel: Panel | null;
  browserVisible: boolean;
  ownsMain: boolean;
};

export function useHomePanes({ sidebarOpen, panel, browserVisible, ownsMain }: OpenPanes) {
  const setting = useMailLayout();
  const windowWidth = useSyncExternalStore(onWindowResize, () => window.innerWidth);
  // Dragging updates the DOM every frame. Re-render only when Auto switches layouts.
  const [dragLayout, setDragLayout] = useState<"full" | "split" | null>(null);
  const { onDrag } = useHandlers({
    onDrag(pane: Pane, width: number | null) {
      if (width === null) {
        setDragLayout(null);
      } else if (setting === "auto") {
        const next = mailLayoutFor(setting, windowWidth, { ...widths, [pane]: width });
        if (next !== mailLayout) setDragLayout(next);
      }
    },
  });
  const sidebar = useStoredWidth("sidebar", onDrag);
  const list = useStoredWidth("list", onDrag);
  const sidebarFits =
    !panel || panelRoom(windowWidth, { sidebar: sidebar.width }) >= paneLimits[panel].min;
  const left = sidebarOpen && sidebarFits ? sidebar.width : 0;
  const room = panelRoom(windowWidth, { sidebar: left });
  const panels = {
    agent: useStoredWidth("agent", onDrag, room),
    calendar: useStoredWidth("calendar", onDrag, room),
  };
  const sides = { sidebar: left, ...(panel && { [panel]: panels[panel].width }) };
  const occupied = { ...sides, list: setting === "split" && !ownsMain ? list.width : 0 };
  const canSplit = canSplitBrowser(windowWidth, occupied);
  const browser = useStoredWidth(
    "browser",
    onDrag,
    panelRoom(windowWidth, occupied),
    browserSplitWidth(windowWidth, occupied),
  );
  const widths = {
    ...sides,
    list: list.width,
    browser: browserVisible && canSplit ? browser.width : 0,
  };
  const mailLayout = dragLayout ?? mailLayoutFor(setting, windowWidth, widths);

  return {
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
