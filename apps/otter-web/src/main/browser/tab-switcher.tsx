import { browserCall } from "@otter/browser/ui/bridge";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { BrowserTabIcon } from "@otter/browser/ui/browser-view";
import { useBrowser } from "@otter/browser/ui/store";
import { cn } from "@otter/ui/lib/utils";
import { tabTitle } from "./tab-actions";
import { HOME, type Switching } from "./tab-switching";

/** ⌃Tab's strip of the tabs, most recently used first (Aside's): the one picked is ringed. */
export function TabSwitcher({
  switching,
  onPick,
  home,
}: {
  switching: Switching;
  onPick: (id: string) => void;
  home?: { title: string; icon: ReactNode };
}) {
  const all = useBrowser((s) => s.tabs);
  const tabs = switching.order.flatMap(
    (id): { id: string; title: string; icon: ReactNode; pageId?: number }[] => {
      if (id === HOME) return home ? [{ id, ...home }] : [];
      const tab = all.find((t) => t.id === id);
      return tab
        ? [{ id, title: tabTitle(tab), icon: <BrowserTabIcon tab={tab} />, pageId: tab.pageId }]
        : [];
    },
  );
  const [thumbnails, setThumbnails] = useState<Record<number, string | null>>({});
  const key = tabs.flatMap((tab) => tab.pageId ?? []).join(",");
  useEffect(() => {
    if (!key) return;
    let live = true;
    void browserCall("browser:thumbnails", key.split(",").map(Number)).then(
      (images) => {
        if (live) setThumbnails(images);
      },
      () => {
        if (live) setThumbnails({});
      },
    );
    return () => {
      live = false;
    };
  }, [key]);

  // Focus leaves the page, so ⌃'s release is the app's to hear (macOS keeps it from a page's).
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => strip.current?.focus(), []);

  // Over the window, not the panel: in full view the home tab may be the one shown.
  return createPortal(
    <div
      ref={strip}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center p-6 outline-none"
    >
      <div className="dropdown-glass flex max-h-full max-w-[min(100%,60rem)] flex-wrap justify-center gap-1 overflow-y-auto rounded-2xl p-2 shadow-overlay [scrollbar-width:none]">
        {tabs.map(({ id, title, icon, pageId }) => {
          const thumbnail = pageId === undefined ? null : thumbnails[pageId];
          return (
            <div
              key={id}
              onMouseDown={(event) => {
                event.preventDefault();
                onPick(id);
              }}
              className={cn(
                "flex w-36 shrink-0 cursor-default flex-col gap-1.5 rounded-xl p-1.5 hover:bg-foreground/[0.05]",
                id === switching.selectedId && "bg-foreground/[0.08]",
              )}
            >
              <div className="flex aspect-[16/10] items-center justify-center overflow-hidden rounded-lg bg-foreground/[0.05]">
                {thumbnail ? (
                  <img
                    src={thumbnail}
                    alt=""
                    className="size-full bg-white object-cover object-top"
                  />
                ) : (
                  <span className="scale-150">{icon}</span>
                )}
              </div>
              <div className="flex min-w-0 items-center gap-1.5 text-xs text-foreground">
                {icon}
                <span className="truncate">{title}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>,
    document.body,
  );
}
