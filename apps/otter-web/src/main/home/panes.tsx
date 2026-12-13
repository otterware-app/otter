import { useLatest } from "@otter/client/use-latest";
import {
  useLayoutEffect,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useMailLayout } from "../theme/interface-settings";
import { cn } from "@otter/ui/lib/utils";
import { mailLayoutFor, panelRoom, paneLimits, type Pane } from "./layout";

const BROWSER_OPEN_WIDTH = 720;
function onWindowResize(listener: () => void): () => void {
  window.addEventListener("resize", listener);
  return () => window.removeEventListener("resize", listener);
}

type DragPane = (pane: Pane, width: number | null) => void;

function useStoredWidth(name: Pane, onDrag: DragPane, room?: number) {
  const { min, max, initial } = paneLimits[name];
  const key = `gmail:pane:${name}`;
  const dir = name === "browser" || name === "calendar" ? -1 : 1;
  const cssVar = name === "sidebar" ? "--workspace-sidebar-width" : undefined;
  const cap = Math.max(min, Math.min(max, room ?? max));
  const [width, setWidth] = useState(() => {
    const saved = Number(localStorage.getItem(key));
    return Number.isFinite(saved) && saved >= min && saved <= max ? saved : initial;
  });

  // Capping what we show preserves the preferred width when the window grows again.
  const shown = Math.min(width, cap);
  const widthRef = useLatest(shown);
  useLayoutEffect(() => {
    if (cssVar) document.documentElement.style.setProperty(cssVar, `${shown}px`);
  }, [cssVar, shown]);
  const paneRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ cleanup: () => void; finish: () => void } | null>(null);
  useEffect(() => () => dragRef.current?.cleanup(), []);

  const start = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    dragRef.current?.finish();
    e.preventDefault();
    const handle = e.currentTarget;
    const pointerId = e.pointerId;
    const startX = e.clientX;
    const startW = widthRef.current;
    let latest = startW;
    let raf = 0;
    let finished = false;
    // Browser guests and message iframes must not swallow the release.
    const cover = document.createElement("div");
    cover.className = "no-drag fixed inset-0 z-[200] touch-none select-none cursor-col-resize";
    document.body.append(cover);
    const apply = () => {
      raf = 0;
      if (paneRef.current) paneRef.current.style.width = `${latest}px`;
      if (frameRef.current) frameRef.current.style.width = `${latest}px`;
      if (cssVar) document.documentElement.style.setProperty(cssVar, `${latest}px`);
      onDrag(name, latest);
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (!(ev.buttons & 1)) {
        finish();
        return;
      }
      latest = Math.min(cap, Math.max(min, startW + dir * (ev.clientX - startX)));
      if (!raf) raf = requestAnimationFrame(apply);
    };
    const cleanup = () => {
      if (finished) return;
      finished = true;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("blur", finish);
      handle.removeEventListener("lostpointercapture", finish);
      if (raf) cancelAnimationFrame(raf);
      cover.remove();
      if (frameRef.current) frameRef.current.style.transitionProperty = "";
      dragRef.current = null;
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
    };
    const finish = () => {
      if (finished) return;
      cleanup();
      apply();
      widthRef.current = latest;
      setWidth(latest);
      onDrag(name, null);
      localStorage.setItem(key, String(latest));
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId === pointerId) finish();
    };
    dragRef.current = { cleanup, finish };
    if (frameRef.current) frameRef.current.style.transitionProperty = "none";
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("blur", finish);
    handle.addEventListener("lostpointercapture", finish);
    handle.setPointerCapture(pointerId);
  };

  const widen = useCallback(
    (to: number) => setWidth((w) => Math.max(w, Math.min(max, Math.max(min, to)))),
    [min, max],
  );

  return { width: shown, start, widen, paneRef, frameRef };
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
  const onDrag: DragPane = (pane, width) => {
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
