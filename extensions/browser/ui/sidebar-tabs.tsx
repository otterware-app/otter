import type { ComponentProps, ReactNode } from "react";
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
  const dropChangesPin = Boolean(active?.data.current?.tab.pinned) !== Boolean(tab.pinned);
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "group/tab relative list-none",
        isDragging && "opacity-30",
        isOver &&
          !isDragging &&
          dropChangesPin && [tab.pinned ? "rounded-xl" : "rounded-md", "ring-1 ring-primary"],
      )}
    >
      <ContextMenu>
        <ContextMenuTrigger>
          <TabButton
            {...(listeners && attributes)}
            {...listeners}
            tab={tab}
            selected={selected}
            onClick={() => onShow(tab.id)}
          />
        </ContextMenuTrigger>
        <ContextMenuContent className="min-w-52">
          <TabMenuItems
            tab={tab}
            onShow={onShow}
            onClose={() => closeBrowserTab(tab)}
            allowCopyLink
          />
        </ContextMenuContent>
      </ContextMenu>
      <TabAction tab={tab} />
    </li>
  );
}

const PINNED_LOOK = {
  base: "relative flex h-10 w-full cursor-pointer items-center justify-center rounded-xl border border-sidebar-line outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
  selected: "control-pressed border-foreground/30",
  idle: "bg-sidebar-control-surface",
};
const ROW_LOOK = {
  base: [
    sidebarRowClassName,
    "px-(--sidebar-row-content-inset) group-hover/tab:pr-8 group-focus-within/tab:pr-8",
  ],
  selected: "bg-sidebar-row-selected text-sidebar-foreground",
  idle: null,
};

function TabButton({
  tab,
  selected,
  ...button
}: { tab: BrowserTab; selected: boolean } & Omit<ComponentProps<"button">, "type" | "className">) {
  const title = tabTitle(tab);
  const look = tab.pinned ? PINNED_LOOK : ROW_LOOK;
  return (
    <button
      type="button"
      {...button}
      aria-current={selected ? "page" : undefined}
      aria-label={tab.pinned ? title : undefined}
      title={tab.url ? `${title}\n${tab.url}` : title}
      className={cn(
        look.base,
        tab.chatId && "pl-[calc(var(--sidebar-row-content-inset)+1rem)]",
        selected
          ? look.selected
          : [
              look.idle,
              "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
            ],
      )}
    >
      <span
        className={cn(
          "flex size-4 shrink-0 items-center justify-center",
          tab.working && "animate-pulse text-primary",
        )}
      >
        <TabIcon tab={tab} title={title} />
      </span>
      {!tab.pinned ? <span className="min-w-0 flex-1 truncate">{title}</span> : null}
      {canResetPinnedTab(tab) ? (
        <span
          aria-hidden
          className="absolute right-1.5 bottom-1.5 size-1.5 rounded-full bg-sidebar-muted-foreground/60 group-hover/tab:invisible group-focus-within/tab:invisible"
        />
      ) : null}
    </button>
  );
}

function TabIcon({ tab, title }: { tab: BrowserTab; title: string }) {
  const showsInitial = tab.pinned && tab.url && !tab.favicon && !tab.loading;
  return showsInitial ? (
    <span className="text-sm font-semibold uppercase">{title.charAt(0)}</span>
  ) : (
    <BrowserTabIcon tab={tab} />
  );
}

const ACTION_CLASS =
  "absolute right-1 flex items-center opacity-0 group-hover/tab:opacity-100 group-focus-within/tab:opacity-100";

function TabAction({ tab }: { tab: BrowserTab }) {
  if (!tab.pinned) {
    return (
      <span className={cn(ACTION_CLASS, "inset-y-0")}>
        <RowButton
          label={tab.chatId ? "Close page" : "Close tab"}
          onClick={() => closeBrowserTab(tab)}
        >
          <XIcon />
        </RowButton>
      </span>
    );
  }
  if (!canResetPinnedTab(tab)) return null;
  return (
    <span className={cn(ACTION_CLASS, "top-0.5 -right-0.5 rounded-pill bg-sidebar-surface")}>
      <RowButton label="Back to pinned page" onClick={() => resetPinnedTab(tab.id)}>
        <RotateCcwIcon />
      </RowButton>
    </span>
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
