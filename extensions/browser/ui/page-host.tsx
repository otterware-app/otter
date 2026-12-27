import { memo, useLayoutEffect, useRef, type CSSProperties, type RefObject } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";

import { BrowserPage } from "./browser-view";
import { useBrowser, type BrowserTab } from "./store";
import { cn } from "@otter/ui/lib/utils";

type Rect = { top: number; left: number; width: number; height: number };
type Surface = {
  rect: Rect;
  clip: string | undefined;
  visible: boolean;
  toolbar?: HTMLDivElement | null;
  toolbarWidth?: number;
  className?: string;
};

const useSurfaces = create<Record<string, Surface>>(() => ({}));

export function isPageVisible(id: string) {
  return useSurfaces.getState()[id]?.visible === true;
}

export function onPageHidden(check: () => void) {
  return useSurfaces.subscribe((surfaces, previous) => {
    if (Object.keys(previous).some((id) => previous[id].visible && !surfaces[id]?.visible))
      queueMicrotask(check);
  });
}

useBrowser.subscribe((state, prev) => {
  if (state.tabs === prev.tabs) return;
  const open = new Set(state.tabs.map((tab) => tab.id));
  const surfaces = Object.entries(useSurfaces.getState());
  if (surfaces.every(([id]) => open.has(id))) return;
  useSurfaces.setState(Object.fromEntries(surfaces.filter(([id]) => open.has(id))), true);
});

const sameRect = (a: Rect, b: Rect) =>
  a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height;

function present(tabId: string, surface: Surface, hideTabId?: string | null) {
  const state = useSurfaces.getState();
  const current = state[tabId];
  const hideCurrent = hideTabId && hideTabId !== tabId ? state[hideTabId] : undefined;
  const sameNext =
    current?.visible === surface.visible &&
    current.className === surface.className &&
    current.toolbar === surface.toolbar &&
    current.toolbarWidth === surface.toolbarWidth &&
    current.clip === surface.clip &&
    sameRect(current.rect, surface.rect);
  const needsHide = Boolean(hideCurrent && hideCurrent.visible);
  if (sameNext && !needsHide) return;
  const patch: Record<string, Surface> = {};
  if (!sameNext) patch[tabId] = surface;
  if (needsHide && hideTabId && hideCurrent) {
    patch[hideTabId] = { ...hideCurrent, visible: false, toolbar: null };
  }
  useSurfaces.setState(patch);
}

/**
 * Where a panel shows a page. The page itself is drawn by PageHost, laid over this; a webview
 * taken out of the document (a panel closing, a chat or mode left) loads its page over again.
 */
export function PageSlot({
  tabId,
  className,
  toolbarRef,
}: {
  tabId: string;
  className?: string;
  toolbarRef?: RefObject<HTMLDivElement | null>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const tabIdRef = useRef(tabId);
  const classNameRef = useRef(className);
  const prevTabIdRef = useRef<string | null>(null);

  const measureRef = useRef<((hidePrev?: string | null) => void) | null>(null);

  // Keep observers alive across tab switches so switching browser tabs never tears down
  // and re-attaches ResizeObserver/MutationObserver trees.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const frame = el.closest("[data-page-clip]");
    const measure = (hidePrev?: string | null) => {
      const { top, left, width, height, right, bottom } = el.getBoundingClientRect();
      const box = frame?.getBoundingClientRect();
      const clip =
        box && (box.left > left || box.right < right || box.top > top || box.bottom < bottom)
          ? `inset(${Math.max(0, box.top - top)}px ${Math.max(0, right - box.right)}px ${Math.max(0, bottom - box.bottom)}px ${Math.max(0, box.left - left)}px)`
          : undefined;
      present(
        tabIdRef.current,
        {
          rect: { top, left, width, height },
          clip,
          visible: width > 0 && height > 0,
          toolbar: toolbarRef?.current,
          toolbarWidth: toolbarRef?.current?.clientWidth,
          className: classNameRef.current,
        },
        hidePrev,
      );
    };
    measureRef.current = measure;
    measure();
    prevTabIdRef.current = tabIdRef.current;

    // Measure after layout, before paint. Waiting another frame leaves the guest
    // behind the divider. Fixed guests don't affect layout and mustn't feed back.
    const observer = new ResizeObserver(() => measure());
    if (toolbarRef?.current) observer.observe(toolbarRef.current);
    const observeAround = () => {
      for (let node: Element | null = el; node; node = node.parentElement) {
        observer.observe(node);
        for (const sibling of node.parentElement?.children ?? []) {
          if (!sibling.hasAttribute("data-browser-page")) observer.observe(sibling);
        }
      }
    };
    observeAround();
    // Focusing a popover before it's placed scrolls the window for a moment.
    const remeasure = () => measure();
    document.addEventListener("scroll", remeasure);
    let pending = 0;
    const added = new MutationObserver(() => {
      if (pending) return;
      pending = requestAnimationFrame(() => {
        pending = 0;
        observeAround();
        measure();
      });
    });
    for (let node = el.parentElement; node; node = node.parentElement)
      added.observe(node, { childList: true });
    return () => {
      cancelAnimationFrame(pending);
      document.removeEventListener("scroll", remeasure);
      observer.disconnect();
      added.disconnect();
      measureRef.current = null;
      const last = tabIdRef.current;
      const current = useSurfaces.getState()[last];
      if (current) useSurfaces.setState({ [last]: { ...current, visible: false, toolbar: null } });
    };
  }, [toolbarRef]);

  useLayoutEffect(() => {
    const prev = prevTabIdRef.current;
    tabIdRef.current = tabId;
    classNameRef.current = className;
    prevTabIdRef.current = tabId;
    measureRef.current?.(prev !== tabId ? prev : null);
  }, [tabId, className]);

  return <div ref={ref} aria-hidden className="pointer-events-none min-h-0 flex-1" />;
}

/**
 * Every page that's been shown, mounted once for the app's life (T3 Code's
 * ElectronBrowserHost). Their order is the tabs' ids, never the strip's: Electron reloads a
 * webview moved in the document.
 */
export const PageHost = memo(function PageHost({ compact }: { compact: boolean }) {
  const tabs = useBrowser(
    useShallow((s) => s.tabs.toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))),
  );
  const presented = useSurfaces(useShallow((s) => Object.keys(s)));
  return tabs.map((tab) =>
    presented.includes(tab.id) || tab.keep ? (
      <HostedPage key={tab.id} tab={tab} compact={compact} />
    ) : null,
  );
});

function HostedPage({ tab, compact }: { tab: BrowserTab; compact: boolean }) {
  const surface = useSurfaces((s) => s[tab.id]) ?? (tab.keep ? UNSEEN : undefined);
  if (!surface) return null;
  return (
    <div
      data-browser-page=""
      inert={!surface.visible}
      className={cn("fixed z-10 flex flex-col overflow-hidden bg-canvas", surface.className)}
      style={
        surface.visible
          ? { ...surface.rect, clipPath: surface.clip }
          : { ...unseenSize(surface), ...(tab.working ? BEHIND : OFFSCREEN) }
      }
    >
      <BrowserPage
        tab={tab}
        active={surface.visible}
        compact={compact}
        toolbar={surface.toolbar}
        toolbarWidth={surface.toolbarWidth}
      />
    </div>
  );
}

/**
 * Where a page that isn't showing waits: off to the side at its last size, so nothing reflows,
 * and Electron stops drawing it. A macOS webview hidden outright can come back blank.
 */
/** A page an agent works in that no panel has shown yet: a laptop's window, off to the side. */
const UNSEEN: Surface = {
  rect: { top: 0, left: 0, width: 1280, height: 800 },
  clip: undefined,
  visible: false,
};

/** Its last size, within the window: Electron cuts what it draws of a page at the window's edge. */
function unseenSize({ rect }: Surface): CSSProperties {
  const { width, height } = rect.width > 0 && rect.height > 0 ? rect : UNSEEN.rect;
  return { width, height, maxWidth: "100vw", maxHeight: "100vh" };
}

const OFFSCREEN: CSSProperties = { top: -100_000, left: -100_000, pointerEvents: "none" };

/**
 * While an agent works in it, an unseen page waits behind the app, still drawn: off-screen, a
 * picture of it would never come. At 0 opacity it wouldn't be drawn either. Adapted from T3 Code's
 * apps/web/src/browser/hostedBrowserWebviewStyle.ts, MIT.
 */
const BEHIND: CSSProperties = { top: 0, left: 0, zIndex: -1, opacity: 0.01, pointerEvents: "none" };
