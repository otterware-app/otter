import { useEffect, useRef, useState, type ReactNode } from "react";
import { useHandlers } from "@otter/client/use-latest";

export function useSidebarPeek(enabled: boolean) {
  const [open, setOpen] = useState(false);
  const timer = useRef(0);
  const hover = (inside: boolean) => {
    window.clearTimeout(timer.current);
    if (!enabled) return;
    if (inside) {
      timer.current = window.setTimeout(() => setOpen(true), open ? 0 : 120);
      return;
    }
    const close = () => {
      if (document.querySelector('[role="menu"], [role="dialog"]')) {
        timer.current = window.setTimeout(close, 300);
        return;
      }
      setOpen(false);
    };
    timer.current = window.setTimeout(close, 200);
  };
  const { close } = useHandlers({
    close() {
      window.clearTimeout(timer.current);
      setOpen(false);
    },
  });
  useEffect(() => {
    if (!enabled) {
      close();
      return;
    }
    window.addEventListener("drop", close);
    window.addEventListener("dragend", close);
    return () => {
      window.clearTimeout(timer.current);
      window.removeEventListener("drop", close);
      window.removeEventListener("dragend", close);
    };
  }, [close, enabled]);
  return { open, hover, close };
}

export function SidebarPeekCard({
  width,
  onHover,
  children,
}: {
  width: number;
  onHover: (inside: boolean) => void;
  children: ReactNode;
}) {
  return (
    <div
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
      style={{ width: `calc(${width}px - 2 * var(--peek-gap))` }}
      className="sidebar-glass not-in-data-window-glass:bg-sidebar-surface absolute bottom-(--peek-gap) left-(--peek-gap) top-[calc(var(--workspace-card-top)+var(--peek-gap))] z-40 overflow-hidden rounded-[calc(var(--radius-xl)-var(--peek-gap))] text-sidebar-foreground transition-opacity duration-150 ease-out [--peek-gap:calc(var(--workspace-gap)/2)] starting:opacity-0"
    >
      <div
        style={{ width }}
        className="absolute bottom-[calc(-1*(var(--peek-gap)+1px))] left-[calc(-1*(var(--peek-gap)+1px))] top-[calc(-1*(var(--peek-gap)+1px))] flex flex-col"
      >
        {children}
      </div>
    </div>
  );
}

export type SidebarPeek = ReturnType<typeof useSidebarPeek>;

export function SidebarPeekEdge({
  onHover,
  rail = false,
}: {
  onHover: SidebarPeek["hover"];
  rail?: boolean;
}) {
  return (
    <div
      aria-hidden
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
      onDragEnter={() => onHover(true)}
      className={
        rail
          ? "no-drag absolute inset-y-0 left-0 z-30 w-1"
          : "absolute inset-y-0 left-0 z-30 w-(--workspace-gap)"
      }
    />
  );
}
