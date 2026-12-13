import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  useSensor,
  useSensors,
  type AutoScrollOptions,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type Modifier,
} from "@dnd-kit/core";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { bringBackChat, settleChat } from "@otter/client/agents/chat-actions";
import { pinChat } from "@otter/client/agents/chat-store";
import { type ChatShelf } from "@otter/client/agents/chat-shelves";
import {
  chatIdAtY,
  createCollisionDetection,
  createSortingStrategy,
  dropTarget,
  planDrop,
  restrictBelowLabel,
  sweepIds,
  type SweepAction,
} from "./drag";
import { createSidebarListMotion } from "./motion";
import { SidebarPointerSensor } from "./pointer";
import { toast } from "@otter/ui/components/toast";
import { useLatest } from "@otter/client/use-latest";
import type { Dispatch, SetStateAction } from "react";
import type { PendingDrop } from "./shelf-items";
import type { ShelfList } from "./use-shelf-list";

const DRAG_DISTANCE = 6;
// dnd-kit's 20% edge zone at full speed runs the list away while the pointer rests near the bottom.
const AUTO_SCROLL: AutoScrollOptions = { threshold: { x: 0, y: 0.05 }, acceleration: 3 };
const DRAG_LABEL_HEIGHT = 24;
const NO_PINS = new Map<string, number>();

type Drag = {
  id: string;
  from: ChatShelf;
  to: ChatShelf | null;
  /** It follows the pointer through the drag, so it lasts as long as the drag does. */
  detect: CollisionDetection;
};

const ANY_TARGET = createCollisionDetection(() => true);

export function useSidebarDrag(
  list: ShelfList,
  now: number,
  draftCount: number,
  setHeld: Dispatch<SetStateAction<PendingDrop | null>>,
) {
  const { items, chatId, shelves, settledOpen, settledShown } = list;
  const [drag, setDrag] = useState<Drag | null>(null);
  const [sweep, setSweep] = useState<{ action: SweepAction; ids: ReadonlySet<string> } | null>(
    null,
  );
  const listRef = useRef<HTMLUListElement | null>(null);
  const motionRef = useRef<ReturnType<typeof createSidebarListMotion> | null>(null);
  const sensorRef = useRef<SidebarPointerSensor | null>(null);
  const labelOffsetRef = useRef(0);
  const shelfOf = new Map(
    items.flatMap((item) => (item.kind === "chat" ? [[item.id, item.shelf] as const] : [])),
  );
  const orderedIds = items.flatMap((item) => (item.kind === "chat" ? [item.id] : []));
  const idsOn = (shelf: ChatShelf) =>
    items.flatMap((item) => (item.kind === "chat" && item.shelf === shelf ? [item.id] : []));

  const shelfOfRef = useLatest(shelfOf);
  const orderedIdsRef = useLatest(orderedIds);
  // T3 Code's drag: a chat dropped among the pinned ones is pinned there, on Settled it settles,
  // among the active ones it comes back.
  const dropChat = (id: string, from: ChatShelf, overId: string) => {
    // Shown at `now` until it's saved, with the time it's saved at.
    const at = now;
    const target = dropTarget(items, id, overId);
    if (!target) return;
    const plan = planDrop({
      id,
      from,
      target,
      pinnedOrder: idsOn("pinned"),
      pinnedAt: new Map(shelves.pinned.map((c) => [c.id, c.pinnedAt ?? 0])),
      now: at,
    });
    if (plan.kind === "none") return;
    const hold: PendingDrop = {
      id,
      shelf: target.shelf,
      at,
      pinnedAt: plan.kind === "pin" ? plan.pinnedAt : NO_PINS,
    };
    setHeld(hold);
    const saves =
      plan.kind === "pin"
        ? [...plan.pinnedAt].map(([pinned, when]) => pinChat(pinned, true, when))
        : plan.kind === "settle"
          ? [settleChat(id)]
          : from === "pinned"
            ? [pinChat(id, false)]
            : [bringBackChat(id)];
    void Promise.allSettled(saves).then((results) => {
      setHeld((h) => (h === hold ? null : h));
      if (results.some((result) => result.status === "rejected"))
        toast.error("Could not move chat");
    });
  };

  // Made once: fresh options would rebuild the DndContext and every row with it.
  const [sensorOptions] = useState(() => ({
    distance: DRAG_DISTANCE,
    onAttach: (sensor: SidebarPointerSensor) => {
      sensorRef.current = sensor;
    },
    onFinish: (started: boolean) => {
      sensorRef.current = null;
      if (started) {
        motionRef.current?.release();
        setDrag(null);
      }
    },
  }));
  const sensors = useSensors(useSensor(SidebarPointerSensor, sensorOptions));
  const restrictBelowPins: Modifier = (args) => restrictBelowLabel(args, labelOffsetRef.current);
  const modifiers = [restrictToVerticalAxis, restrictBelowPins, restrictToFirstScrollableAncestor];
  const onDragStart = (event: DragStartEvent) => {
    const id = String(event.active.id);
    const from = shelfOf.get(id);
    if (from === undefined) return;
    motionRef.current?.suspend();
    const list = listRef.current;
    const header = list?.querySelector<HTMLElement>('[data-marker="pinned-header"]');
    if (list && header) {
      const listRect = list.getBoundingClientRect();
      const scale = list.offsetWidth > 0 ? listRect.width / list.offsetWidth : 1;
      labelOffsetRef.current =
        header.getBoundingClientRect().top - listRect.top + DRAG_LABEL_HEIGHT * scale;
    } else {
      labelOffsetRef.current = 0;
    }
    const pinnedOrder = idsOn("pinned");
    const detect = createCollisionDetection(
      (overId) => {
        const target = dropTarget(items, id, overId);
        if (target === null) return false;
        const plan = planDrop({ id, from, target, pinnedOrder, pinnedAt: NO_PINS, now: 0 });
        return plan.kind !== "none";
      },
      {
        items,
        activationY:
          event.activatorEvent instanceof PointerEvent ? event.activatorEvent.clientY : null,
      },
    );
    setDrag({ id, from, to: from, detect });
  };
  const onDragOver = (event: DragOverEvent) => {
    const id = String(event.active.id);
    const target = event.over ? dropTarget(items, id, String(event.over.id)) : null;
    setDrag((d) => (d === null || d.id !== id ? d : { ...d, to: target?.shelf ?? null }));
  };
  const onDragEnd = (event: DragEndEvent) => {
    const id = String(event.active.id);
    const from = shelfOf.get(id);
    if (from !== undefined && event.over) dropChat(id, from, String(event.over.id));
  };
  // A drag whose row left the list (deleted, or settled elsewhere) can never drop.
  useEffect(() => {
    if (drag !== null && !items.some((item) => item.kind === "chat" && item.id === drag.id))
      sensorRef.current?.cancel();
  }, [drag, items]);

  const dragId = drag?.id;
  const dragFrom = drag?.from;
  const collisionDetection = drag?.detect ?? ANY_TARGET;
  // Where the dragged chat would sort on each shelf: on top of the active and settled ones, as
  // coming back and settling date it now.
  const onTop = (shelf: "active" | "settled", ids: string[]) =>
    dragId === undefined || dragFrom === shelf
      ? ids
      : [dragId, ...ids.filter((id) => id !== dragId)];
  const sortingStrategy = createSortingStrategy({
    items,
    activeOrder: onTop("active", idsOn("active")),
    settledOrder: onTop(
      "settled",
      shelves.settled.map((c) => c.id),
    ),
    settledExpanded: settledOpen,
    settledVisibleCount: settledShown,
    openId: chatId,
    snoozedCount: shelves.snoozed.length,
    boundaryLabelHeight: DRAG_LABEL_HEIGHT,
  });
  const dragTo = drag === null ? null : drag.to;

  // Press Settle, Unsettle or Wake and sweep over the rows to do it to each (T3 Code's).
  const startSweep = (originId: string, action: SweepAction, event: ReactPointerEvent) => {
    if (!event.isPrimary || event.button !== 0) return;
    event.stopPropagation();
    const originShelf = shelfOfRef.current.get(originId);
    const canApply = (id: string) => shelfOfRef.current.get(id) === originShelf;
    let targetId: string | null = null;
    let swept: string[] = [];
    const sweepTo = (id: string | null) => {
      if (id === null || id === targetId) return;
      targetId = id;
      swept = sweepIds(orderedIdsRef.current, originId, id, canApply);
      setSweep({ action, ids: new Set(swept) });
    };
    sensorRef.current = new SidebarPointerSensor({
      active: originId,
      event: event.nativeEvent,
      options: {
        distance: DRAG_DISTANCE,
        onAttach: () => {},
        onFinish: () => {
          sensorRef.current = null;
          setSweep(null);
        },
      },
      onPending: () => {},
      onStart: () => sweepTo(originId),
      onMove: ({ y }) => sweepTo(listRef.current && chatIdAtY(listRef.current, y)),
      onEnd: () => {
        for (const id of swept.filter(canApply)) {
          void (action === "settle" ? settleChat(id) : bringBackChat(id));
        }
      },
      onCancel: () => {},
      onAbort: () => {},
    });
  };
  // Stable, so its cleanup runs only as the list goes (search replaces it).
  const attachList = useCallback((node: HTMLUListElement) => {
    listRef.current = node;
    const motion = createSidebarListMotion(node);
    motionRef.current = motion;
    motion.update(false);
    return () => {
      // A drag whose rows are gone can never drop.
      sensorRef.current?.cancel();
      motion.dispose();
      if (motionRef.current === motion) motionRef.current = null;
      if (listRef.current === node) listRef.current = null;
    };
  }, []);
  // Rows glide to where a change puts them, except rows a shelf opens or closes on, which would
  // travel over the headers anchored at the bottom.
  const animate = drag === null && items.length + draftCount > 0;
  useLayoutEffect(() => {
    motionRef.current?.update(animate);
  });
  const toggleShelf = (toggle: () => void) => {
    motionRef.current?.suspend();
    toggle();
  };

  return {
    context: {
      sensors,
      autoScroll: AUTO_SCROLL,
      collisionDetection,
      modifiers,
      onDragStart,
      onDragOver,
      onDragEnd,
    },
    sortingStrategy,
    attachList,
    drag: { from: drag?.from ?? null, to: dragTo, toggleShelf, sweep, startSweep },
  };
}
export type ChatDrag = ReturnType<typeof useSidebarDrag>["drag"];
