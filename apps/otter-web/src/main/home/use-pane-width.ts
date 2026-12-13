import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useLatest } from "@otter/client/use-latest";
import { paneLimits, type Pane } from "./layout";

type DragPane = (pane: Pane, width: number | null) => void;

type Drag = { handle: Element; cleanup: () => void; finish: () => void };

export function useStoredWidth(name: Pane, onDrag: DragPane, room?: number) {
  const { min, max, initial } = paneLimits[name];
  const key = `gmail:pane:${name}`;
  const dir = name === "browser" || name === "calendar" ? -1 : 1;
  const cssVar = name === "sidebar" ? "--workspace-sidebar-width" : undefined;
  const cap = Math.max(min, Math.min(max, room ?? max));
  const [width, setWidth] = useState(() => {
    const saved = Number(localStorage.getItem(key));
    return Number.isFinite(saved) && saved >= min && saved <= max ? saved : initial;
  });
  const shown = Math.min(width, cap);
  const widthRef = useLatest(shown);
  const paneRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<Drag | null>(null);
  useLayoutEffect(() => {
    if (!cssVar) return;
    const style = document.documentElement.style;
    style.setProperty(cssVar, `${shown}px`);
    return () => {
      style.removeProperty(cssVar);
    };
  }, [cssVar, shown]);

  useLayoutEffect(() => () => dragRef.current?.cleanup(), []);
  useLayoutEffect(() => {
    // Removing the handle can drop pointer capture without delivering lostpointercapture to it.
    const drag = dragRef.current;
    if (drag && (!drag.handle.isConnected || drag.handle.closest("[inert]"))) drag.finish();
  });

  const start = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    dragRef.current?.finish();
    const { currentTarget: handle, pointerId, clientX: startX } = e;
    e.preventDefault();
    try {
      handle.setPointerCapture(pointerId);
    } catch {
      return;
    }

    const startW = widthRef.current;
    let latest = startW;
    let painted = `${startW}px`;
    let raf = 0;
    let finished = false;
    const pane = paneRef.current;
    const frame = frameRef.current;
    const priorTransition = frame?.style.transitionProperty ?? "";
    if (frame) frame.style.transitionProperty = "none";

    // Browser guests and message iframes must not swallow the release.
    const cover = document.createElement("div");
    cover.className = "no-drag fixed inset-0 z-[200] touch-none select-none cursor-col-resize";
    document.body.append(cover);
    const paint = () => {
      const width = `${latest}px`;
      // React may already have collapsed the frame or expanded the pane to full width.
      if (pane?.style.width === painted) pane.style.width = width;
      if (frame?.style.width === painted) frame.style.width = width;
      if (cssVar) document.documentElement.style.setProperty(cssVar, width);
      painted = width;
    };
    const apply = () => {
      raf = 0;
      if (finished) return;
      paint();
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
      if (frame) frame.style.transitionProperty = priorTransition;
      dragRef.current = null;
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
    };
    const finish = () => {
      if (finished) return;
      paint();
      cleanup();
      widthRef.current = latest;
      setWidth(latest);
      onDrag(name, null);
      localStorage.setItem(key, String(latest));
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId === pointerId) finish();
    };
    dragRef.current = { handle, cleanup, finish };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("blur", finish);
    handle.addEventListener("lostpointercapture", finish);
  };

  const widen = useCallback(
    (to: number) => setWidth((w) => Math.max(w, Math.min(max, Math.max(min, to)))),
    [min, max],
  );

  return { width: shown, start, widen, paneRef, frameRef };
}
