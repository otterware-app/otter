import { useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { useResizeDrag } from "../use-resize-drag";

type Size = { width: number; height: number };
type Axis = "width" | "height" | "both";
const SIZE_KEY = "gmail:chat-window-size";

function loadSize(): Size | null {
  try {
    const saved = JSON.parse(localStorage.getItem(SIZE_KEY) ?? "null");
    return saved && saved.width > 0 && saved.height > 0 ? saved : null;
  } catch {
    return null;
  }
}

/** The same margins as the default size's `calc(100% - …)`. */
function fit(size: Size, area: DOMRect | undefined): Size {
  const maxWidth = area ? area.width - 24 : Infinity;
  const maxHeight = area ? area.height - 88 : Infinity;
  return {
    width: Math.round(Math.max(320, Math.min(maxWidth, size.width))),
    height: Math.round(Math.max(280, Math.min(maxHeight, size.height))),
  };
}

export function useWindowSize(panelRef: RefObject<HTMLDivElement | null>) {
  const drag = useResizeDrag();
  const [size, setSize] = useState(loadSize);
  const commitSize = (next: Size) => {
    setSize(next);
    localStorage.setItem(SIZE_KEY, JSON.stringify(next));
  };
  const resized = (axis: Axis, dx: number, dy: number) => {
    const panel = panelRef.current!;
    const start = panel.getBoundingClientRect();
    return fit(
      {
        width: start.width + (axis === "height" ? 0 : dx),
        height: start.height + (axis === "width" ? 0 : dy),
      },
      panel.offsetParent?.getBoundingClientRect(),
    );
  };

  const startResize = (event: PointerEvent<HTMLButtonElement>, axis: Axis) => {
    if (event.button !== 0 || !panelRef.current) return;
    event.preventDefault();
    const panel = panelRef.current;
    const startSize = resized(axis, 0, 0);
    let latest = startSize;

    const cursor = axis === "both" ? "nwse-resize" : axis === "width" ? "ew-resize" : "ns-resize";
    drag(
      event,
      cursor,
      (dx, dy) => {
        latest = fit(
          {
            width: startSize.width + (axis === "height" ? 0 : -dx),
            height: startSize.height + (axis === "width" ? 0 : -dy),
          },
          panel.offsetParent?.getBoundingClientRect(),
        );
        panel.style.width = `${latest.width}px`;
        panel.style.height = `${latest.height}px`;
      },
      () => commitSize(latest),
    );
  };

  const resizeWithKeys = (event: KeyboardEvent<HTMLButtonElement>, axis: Axis) => {
    const step = event.shiftKey ? 32 : 16;
    const dx = { ArrowLeft: step, ArrowRight: -step }[event.key] ?? 0;
    const dy = { ArrowUp: step, ArrowDown: -step }[event.key] ?? 0;
    if ((axis === "height" || !dx) && (axis === "width" || !dy)) return;
    event.preventDefault();
    commitSize(resized(axis, dx, dy));
  };

  return { size, startResize, resizeWithKeys };
}
