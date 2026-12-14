import type { ReactNode } from "react";
import {
  SortableContext,
  rectSortingStrategy,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { RotateCcwIcon, XIcon } from "lucide-react";
import { BrowserTabIcon } from "./browser-tab-icon";
import { resetPinnedTab, type BrowserTab } from "./store";
import { IconButton } from "@otter/ui/components/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@otter/ui/components/context-menu";
import { sidebarRowClassName } from "@otter/ui/components/sidebar";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";

import { canResetPinnedTab, closeBrowserTab, tabTitle } from "./tab-actions";
import { TabMenuItems } from "./tab-menu";

export function SidebarTabs({
  tabs,
  selectedId,
  onShow,
}: {
  tabs: BrowserTab[];
  selectedId: string | null;
  onShow: (id: string) => void;
}) {
  const pinned = Boolean(tabs[0]?.pinned);
  const ids = tabs.map((tab) => tab.id);
  return (
    <SortableContext
      items={ids}
      strategy={pinned ? rectSortingStrategy : verticalListSortingStrategy}
      disabled={Boolean(tabs[0]?.chatId)}
    >
      <ul
        aria-label={pinned ? "Pinned tabs" : undefined}
        className={pinned ? "grid grid-cols-4 gap-1.5" : "flex flex-col"}
      >
        {tabs.map((tab) => (
          <TabRow key={tab.id} tab={tab} selected={selectedId === tab.id} onShow={onShow} />
        ))}
      </ul>
    </SortableContext>
  );
}

function TabRow({
  tab,
  selected,
  onShow,
}: {
  tab: BrowserTab;
  selected: boolean;
  onShow: (id: string) => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging, isOver, active } =
    useSortable({
      id: tab.id,
      data: { tab },
    });
  const title = tabTitle(tab);
  const close = () => closeBrowserTab(tab);
  const drifted = canResetPinnedTab(tab);
  const trailing = tab.pinned ? (
    drifted ? (
      <RowButton label="Back to pinned page" onClick={() => resetPinnedTab(tab.id)}>
        <RotateCcwIcon />
      </RowButton>
    ) : null
  ) : (
    <RowButton label={tab.chatId ? "Close page" : "Close tab"} onClick={close}>
      <XIcon />
    </RowButton>
  );
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "group/tab relative list-none",
        isDragging && "opacity-30",
        isOver &&
          !isDragging &&
          Boolean(active?.data.current?.tab.pinned) !== Boolean(tab.pinned) && [
            tab.pinned ? "rounded-xl" : "rounded-md",
            "ring-1 ring-primary",
          ],
      )}
    >
      <ContextMenu>
        <ContextMenuTrigger>
          <button
            type="button"
            {...(listeners && attributes)}
            {...listeners}
            aria-current={selected ? "page" : undefined}
            aria-label={tab.pinned ? title : undefined}
            title={tab.url ? `${title}\n${tab.url}` : title}
            onClick={() => onShow(tab.id)}
            className={cn(
              tab.pinned
                ? "relative flex h-10 w-full cursor-pointer items-center justify-center rounded-xl border border-sidebar-line outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                : [sidebarRowClassName, "px-(--sidebar-row-content-inset)"],
              tab.chatId && "pl-[calc(var(--sidebar-row-content-inset)+1rem)]",
              !tab.pinned && trailing && "group-hover/tab:pr-8 group-focus-within/tab:pr-8",
              tab.pinned && !selected && "bg-sidebar-control-surface",
              selected
                ? tab.pinned
                  ? "control-pressed border-foreground/30"
                  : "bg-sidebar-row-selected text-sidebar-foreground"
                : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
            )}
          >
            <span
              className={cn(
                "flex size-4 shrink-0 items-center justify-center",
                tab.working && "animate-pulse text-primary",
              )}
            >
              {tab.pinned && !tab.favicon && tab.url && !tab.loading ? (
                <span className="text-sm font-semibold uppercase">{title.charAt(0)}</span>
              ) : (
                <BrowserTabIcon tab={tab} />
              )}
            </span>
            {!tab.pinned ? <span className="min-w-0 flex-1 truncate">{title}</span> : null}
            {drifted ? (
              <span
                aria-hidden
                className="absolute right-1.5 bottom-1.5 size-1.5 rounded-full bg-sidebar-muted-foreground/60 group-hover/tab:invisible group-focus-within/tab:invisible"
              />
            ) : null}
          </button>
        </ContextMenuTrigger>
        <ContextMenuContent className="min-w-52">
          <TabMenuItems tab={tab} onShow={onShow} onClose={close} allowCopyLink />
        </ContextMenuContent>
      </ContextMenu>
      {trailing ? (
        <span
          className={cn(
            "absolute right-1 flex items-center opacity-0 group-hover/tab:opacity-100 group-focus-within/tab:opacity-100",
            tab.pinned ? "top-0.5 -right-0.5 rounded-pill bg-sidebar-surface" : "inset-y-0",
          )}
        >
          {trailing}
        </span>
      ) : null}
    </li>
  );
}

function RowButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <HintTooltip label={label}>
      <IconButton
        label={label}
        size="icon-xs"
        className="size-5 rounded-pill text-sidebar-muted-foreground hover:bg-sidebar-row-active hover:text-sidebar-foreground"
        onClick={onClick}
      >
        {children}
      </IconButton>
    </HintTooltip>
  );
}
