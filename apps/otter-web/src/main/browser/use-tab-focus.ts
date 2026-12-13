import { useLayoutEffect, useRef, type RefObject } from "react";
import { useBrowser } from "@otter/browser/ui/store";

export function useTabFocus(visible: boolean) {
  const frame = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!visible) return;
    return () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, [visible]);

  return (id: string, list?: RefObject<HTMLDivElement | null>) => {
    if (!visible) return;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    const previous = document.activeElement;
    const focus = () => {
      frame.current = null;
      if (useBrowser.getState().activeId !== id) return;
      if (document.activeElement !== previous && document.activeElement !== document.body) return;
      const target = list
        ? list.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
        : document.querySelector<HTMLElement>("[data-browser-page]:not([inert]) webview");
      target?.focus();
    };
    // A hosted webview needs another frame for its surface to become visible.
    frame.current = requestAnimationFrame(() => {
      if (list) focus();
      else frame.current = requestAnimationFrame(focus);
    });
  };
}
