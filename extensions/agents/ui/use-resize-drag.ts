import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";

// Pages and message frames must not swallow a resize's pointer release.
export function beginResize(
  origin: Pick<ReactPointerEvent, "pointerId" | "clientX" | "clientY">,
  cursor: string,
  resize: (dx: number, dy: number) => void,
  commit: () => void,
) {
  const { pointerId, clientX, clientY } = origin;
  const cover = document.createElement("div");
  cover.className = "no-drag fixed inset-0 z-[200] touch-none select-none";
  cover.style.cursor = cursor;
  document.body.append(cover);
  const move = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    if (!(event.buttons & 1)) return finish();
    resize(event.clientX - clientX, event.clientY - clientY);
  };
  const end = (event: PointerEvent) => {
    if (event.pointerId === pointerId) finish();
  };
  const cleanup = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    window.removeEventListener("blur", finish);
    cover.remove();
  };
  const finish = () => {
    cleanup();
    commit();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
  window.addEventListener("blur", finish);
  return cleanup;
}

export function useResizeDrag() {
  const cleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanup.current?.(), []);
  return (...[origin, cursor, resize, commit]: Parameters<typeof beginResize>) => {
    cleanup.current?.();
    cleanup.current = beginResize(origin, cursor, resize, () => {
      cleanup.current = null;
      commit();
    });
  };
}
