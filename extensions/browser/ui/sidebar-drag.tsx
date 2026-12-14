import { useState, type ReactNode } from "react";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { arrayMove } from "@dnd-kit/sortable";
import { toast } from "@otter/ui/components/toast";
import { cn } from "@otter/ui/lib/utils";
import { bookmarkUrl, saveBookmark, useBookmarks } from "./bookmarks";
import { BrowserTabIcon } from "./browser-tab-icon";
import { pinTab, unpinTab, reorderGroupTabs, useBrowser, type BrowserTab } from "./store";
import { tabTitle } from "./tab-actions";

async function dropBookmark(tab: BrowserTab, folderId?: string) {
  const url = bookmarkUrl(tab.url);
  if (!url) return;
  const items = useBookmarks.getState();
  const folder = items.find((item) => item.kind === "folder" && item.id === folderId);
  if (folderId && !folder) return;
  if (
    items.some((item) => item.kind === "page" && item.url === url && item.folderId === folderId)
  ) {
    toast.success("Already bookmarked here");
    return;
  }
  try {
    await saveBookmark({
      kind: "page",
      id: crypto.randomUUID(),
      title: tabTitle(tab),
      url,
      folderId,
      favicon: tab.favicon ?? undefined,
    });
    toast.success(folder ? `Saved to ${folder.title}` : "Bookmark saved");
  } catch {
    toast.error("Couldn’t save your bookmarks on this device.");
  }
}

function dropTab({ active, over }: DragEndEvent) {
  if (!over || active.id === over.id) return;
  const tabs = useBrowser.getState().tabs;
  const tab = tabs.find((t) => t.id === active.id);
  if (!tab || tab.chatId) return;
  const id = String(over.id);
  if (id === "bookmarks") return void dropBookmark(tab);
  if (id.startsWith("folder:")) return void dropBookmark(tab, id.slice(7));
  if (id === "pins") return pinTab(tab.id);
  if (id === "tabs") return unpinTab(tab.id);
  const target = tabs.find((t) => t.id === id);
  if (!target || target.chatId) return;
  const pinned = Boolean(target.pinned);
  if (pinned !== Boolean(tab.pinned)) {
    if (pinned) pinTab(tab.id);
    else unpinTab(tab.id);
  }
  const ids = useBrowser
    .getState()
    .tabs.filter((t) => !t.chatId && Boolean(t.pinned) === pinned)
    .map((t) => t.id);
  reorderGroupTabs(pinned, arrayMove(ids, ids.indexOf(tab.id), ids.indexOf(id)));
}

export function SidebarDrag({ children }: { children: ReactNode }) {
  const [dragging, setDragging] = useState<BrowserTab | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }));
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={(args) => {
        const hits = pointerWithin(args);
        // A folder or pin takes precedence over its enclosing section.
        return hits.length > 1
          ? hits.filter((hit) => hit.id !== "pins" && hit.id !== "bookmarks")
          : hits;
      }}
      onDragStart={({ active }) => setDragging(active.data.current?.tab ?? null)}
      onDragCancel={() => setDragging(null)}
      onDragEnd={(event) => {
        setDragging(null);
        dropTab(event);
      }}
    >
      {children}
      <DragOverlay dropAnimation={null} className="pointer-events-none">
        {dragging ? (
          <div className="dropdown-glass relative top-11 left-3 flex h-full items-center justify-center gap-2 rounded-xl px-2 text-body text-popover-foreground shadow-overlay">
            <BrowserTabIcon tab={dragging} />
            {!dragging.pinned ? (
              <span className="min-w-0 flex-1 truncate">{tabTitle(dragging)}</span>
            ) : null}
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

export function TabDropZone({
  id,
  children,
  className,
}: {
  id: "pins" | "tabs" | "bookmarks" | `folder:${string}`;
  children: ReactNode;
  className?: string;
}) {
  const { active, isOver, setNodeRef } = useDroppable({ id });
  const tab: BrowserTab | undefined = active?.data.current?.tab;
  const canDrop =
    tab && (id === "pins" ? !tab.pinned : id === "tabs" ? tab.pinned : bookmarkUrl(tab.url));
  return (
    <div
      ref={setNodeRef}
      className={cn(
        className,
        canDrop && isOver && "rounded-xl bg-sidebar-row-hover ring-1 ring-inset ring-primary/70",
      )}
    >
      {id === "pins" && !children && canDrop ? (
        <div className="flex h-10 items-center justify-center rounded-xl border border-dashed border-foreground/30 text-xs text-muted-foreground">
          Drop to pin
        </div>
      ) : (
        children
      )}
    </div>
  );
}
