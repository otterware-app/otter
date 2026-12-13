import { useState } from "react";
import { useResizeDrag } from "../use-resize-drag";

const WIDTH_KEY = "gmail:pane:workspace-chat";
const fit = (width: number) => Math.min(900, Math.max(340, width));

export function useChatWidth() {
  const [width, setWidth] = useState(() => {
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(saved) && saved > 0 ? fit(saved) : 460;
  });
  const drag = useResizeDrag();
  const start = (event: React.PointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    let latest = width;
    drag(
      event,
      "col-resize",
      (dx) => {
        latest = fit(width + dx);
        setWidth(latest);
      },
      () => localStorage.setItem(WIDTH_KEY, String(latest)),
    );
  };
  return { width, start };
}
