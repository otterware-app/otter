import { type ListMarker } from "./drag";
import { DragBoundary, ShelfHeader, ShelfPlaceholder } from "./chat-list";
import { cn } from "@otter/ui/lib/utils";
import type { ChatDrag } from "./use-sidebar-drag";
import type { ShelfList } from "./use-shelf-list";

export function ShelfMarker({
  marker,
  list,
  drag,
}: {
  marker: ListMarker;
  list: ShelfList;
  drag: ChatDrag;
}) {
  const { shelves, visibleSettled, settledOpen, snoozedOpen } = list;
  const { from, to: dragTo, toggleShelf } = drag;
  switch (marker) {
    case "pinned-header":
    case "pinned-divider":
      return (
        <DragBoundary
          marker={marker}
          label={marker === "pinned-header" ? "Pinned" : "Active"}
          visible={from !== null}
          dropTarget={dragTo === (marker === "pinned-header" ? "pinned" : "active")}
        />
      );
    case "active-placeholder":
      return (
        <ShelfPlaceholder
          marker={marker}
          label="Active"
          visible={
            from !== null &&
            (shelves.active.length === 0 ||
              (from === "active" &&
                shelves.active.length === 1 &&
                dragTo !== null &&
                dragTo !== "active"))
          }
          dropTarget={dragTo === "active"}
        />
      );
    case "settled-placeholder":
      return (
        <ShelfPlaceholder
          marker={marker}
          label="Settled"
          visible={
            from !== null &&
            (visibleSettled === 0 ||
              (from === "settled" &&
                visibleSettled === 1 &&
                dragTo !== null &&
                dragTo !== "settled"))
          }
          dropTarget={dragTo === "settled"}
        />
      );
    case "snoozed-header":
      return (
        <ShelfHeader
          marker={marker}
          className="mt-auto"
          label="Snoozed"
          count={shelves.snoozed.length}
          open={snoozedOpen}
          onToggle={() => toggleShelf(list.toggleSnoozed)}
        />
      );
    case "settled-header":
      return (
        <ShelfHeader
          marker={marker}
          className={cn(shelves.snoozed.length === 0 && "mt-auto")}
          label="Settled"
          count={shelves.settled.length}
          open={settledOpen}
          onToggle={() => toggleShelf(list.toggleSettled)}
          dragging={from !== null}
          dropTarget={dragTo === "settled"}
        />
      );
  }
}
