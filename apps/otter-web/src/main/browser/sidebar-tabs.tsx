import type { ReactNode } from "react";
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { RotateCcwIcon, XIcon } from "lucide-react";
import { BrowserTabIcon } from "@otter/browser/ui/browser-view";
import { reorderGroupTabs, resetPinnedTab, type BrowserTab } from "@otter/browser/ui/store";
import { IconButton } from "@otter/ui/components/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@otter/ui/components/context-menu";
import { sidebarRowClassName } from "@otter/ui/components/sidebar";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";

import { AgentIcon } from "../agent/agent-icon";
import { canResetPinnedTab, closeBrowserTab, tabTitle } from "./tab-actions";
import { TabMenuItems } from "./tab-menu";

export function SidebarTabs({
  tabs,
  selectedId,
  onShow,
  sortable,
}: {
  tabs: BrowserTab[];
  selectedId: string | null;
  onShow: (id: string) => void;
  sortable: boolean;
}) {
  const ids = tabs.map((tab) => tab.id);
  // A few pixels before a drag starts, so a click still selects.
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!sortable || !over || active.id === over.id) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    reorderGroupTabs(Boolean(tabs[from]?.pinned), arrayMove(ids, from, to));
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis]}
      onDragEnd={onDragEnd}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy} disabled={!sortable}>
        <ul className="flex flex-col">
          {tabs.map((tab) => (
            <TabRow key={tab.id} tab={tab} selected={selectedId === tab.id} onShow={onShow} />
          ))}
        </ul>
      </SortableContext>
    </DndContext>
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
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: tab.id,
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
      className={cn("group/tab relative list-none", isDragging && "z-20 opacity-80")}
    >
      <ContextMenu>
        <ContextMenuTrigger>
          <button
            type="button"
            {...attributes}
            {...listeners}
            aria-current={selected ? "page" : undefined}
            title={tab.url ? `${title}\n${tab.url}` : title}
            onClick={() => onShow(tab.id)}
            className={cn(
              sidebarRowClassName,
              "px-(--sidebar-row-content-inset)",
              trailing ? "pr-8" : null,
              selected
                ? "bg-sidebar-row-selected text-sidebar-foreground"
                : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
            )}
          >
            <span
              className={cn(
                "flex size-4 shrink-0 items-center justify-center",
                tab.working && "animate-pulse",
              )}
            >
              <BrowserTabIcon tab={tab} />
            </span>
            <span className="min-w-0 flex-1 truncate">{title}</span>
            {tab.chatId ? (
              <AgentIcon
                className={cn(
                  "size-3.5 shrink-0 text-sidebar-muted-foreground",
                  trailing && "group-hover/tab:invisible group-focus-within/tab:invisible",
                  tab.working && "animate-pulse text-primary",
                )}
              />
            ) : drifted ? (
              <span
                aria-hidden
                className="size-1.5 shrink-0 rounded-full bg-sidebar-muted-foreground/60 group-hover/tab:invisible group-focus-within/tab:invisible"
              />
            ) : null}
          </button>
        </ContextMenuTrigger>
        <ContextMenuContent className="min-w-52">
          <TabMenuItems tab={tab} onShow={onShow} onClose={close} allowCopyLink />
        </ContextMenuContent>
      </ContextMenu>
      {trailing ? (
        <span className="absolute inset-y-0 right-1 flex items-center opacity-0 group-hover/tab:opacity-100 group-focus-within/tab:opacity-100">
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
        className="size-5 text-sidebar-muted-foreground hover:bg-sidebar-row-active hover:text-sidebar-foreground"
        onClick={onClick}
      >
        {children}
      </IconButton>
    </HintTooltip>
  );
}
