/**
 * Adapted from T3 Code (github.com/pingdotgg/t3code at a1e7ac2b2; MIT, see THIRD_PARTY_NOTICES.md):
 * apps/web/src/components/Sidebar.drag.ts and the drag half of Sidebar.logic.ts.
 */
import { closestCenter, type CollisionDetection, type Modifier } from "@dnd-kit/core";
import {
  defaultAnimateLayoutChanges,
  type AnimateLayoutChanges,
  type SortingStrategy,
} from "@dnd-kit/sortable";
import type { Chat } from "@otter/contracts/chats";
import type { ChatShelf } from "../../client/chat-shelves.ts";

/** Snoozed chats can't take a drop: there's no wake time to give them. */
export type DropShelf = Exclude<ChatShelf, "snoozed">;

export type ListMarker =
  | "pinned-header"
  | "pinned-divider"
  | "active-placeholder"
  | "snoozed-header"
  | "settled-header"
  | "settled-placeholder";

type ChatItem = { readonly kind: "chat"; readonly id: string; readonly shelf: ChatShelf };
export type ListItem = ChatItem | { readonly kind: "marker"; readonly marker: ListMarker };

export const markerId = (marker: ListMarker) => `sidebar-marker-${marker}`;
export const listItemId = (item: ListItem) =>
  item.kind === "chat" ? item.id : markerId(item.marker);

export const isCard = (shelf: ChatShelf) => shelf === "pinned" || shelf === "active";
const isShelfHeader = (item: ListItem | undefined) =>
  item?.kind === "marker" && (item.marker === "snoozed-header" || item.marker === "settled-header");

// Sortable owns drag transforms; replaying committed order would animate drops twice.
export const animateLayoutChanges: AnimateLayoutChanges = (args) =>
  args.isSorting ? defaultAnimateLayoutChanges(args) : false;

function shelfAtSlot(items: readonly ListItem[], index: number): ChatShelf {
  let shelf: ChatShelf = "pinned";
  for (let i = 0; i < index && i < items.length; i += 1) {
    const item = items[i]!;
    if (item.kind !== "marker") continue;
    if (item.marker === "pinned-divider") shelf = "active";
    else if (item.marker === "snoozed-header") shelf = "snoozed";
    else if (item.marker === "settled-header") shelf = "settled";
  }
  return shelf;
}

export type DropTarget = {
  readonly shelf: DropShelf;
  readonly pinnedOrder: readonly string[];
};

/** Where the chat would land dropped on `overId`, with the pinned chats' order then. */
export function dropTarget(
  items: readonly ListItem[],
  activeId: string,
  overId: string,
): DropTarget | null {
  const activeIndex = items.findIndex((item) => listItemId(item) === activeId);
  const overIndex = items.findIndex((item) => listItemId(item) === overId);
  if (activeIndex === -1 || overIndex === -1 || items[activeIndex]?.kind !== "chat") return null;
  const moved = items.filter((_, index) => index !== activeIndex);
  moved.splice(overIndex, 0, items[activeIndex]!);
  const shelf = shelfAtSlot(moved, overIndex);
  if (shelf === "snoozed") return null;
  const pinnedOrder: string[] = [];
  for (const item of moved) {
    if (item.kind === "marker") {
      if (item.marker === "pinned-divider") break;
    } else pinnedOrder.push(item.id);
  }
  return { shelf, pinnedOrder };
}

export type DropVerb = "pin" | "unpin" | "settle" | "unsettle" | "wake";

export function dropVerb(from: ChatShelf, to: ChatShelf | null): DropVerb | null {
  if (to === null || to === from || to === "snoozed") return null;
  if (to === "pinned") return "pin";
  if (to === "settled") return "settle";
  if (from === "pinned") return "unpin";
  if (from === "settled") return "unsettle";
  return "wake";
}

export type DropPlan =
  | { readonly kind: "none" | "active" | "settle" }
  /** The pinned chats' new `pinnedAt`, the dropped one's among them. */
  | { readonly kind: "pin"; readonly pinnedAt: ReadonlyMap<string, number> };

/**
 * Active chats keep to when you last came back to them, so one dropped there from another shelf
 * goes to the top, and moving one within them does nothing. Pinned chats keep the order you drop
 * them in, through `pinnedAt`.
 */
export function planDrop(input: {
  id: string;
  from: ChatShelf;
  target: DropTarget;
  pinnedOrder: readonly string[];
  pinnedAt: ReadonlyMap<string, number>;
  now: number;
}): DropPlan {
  const { id, from, target, pinnedOrder } = input;
  switch (target.shelf) {
    case "active":
      return { kind: from === "active" ? "none" : "active" };
    case "settled":
      return { kind: from === "settled" ? "none" : "settle" };
    case "pinned": {
      const order = target.pinnedOrder;
      if (
        from === "pinned" &&
        order.length === pinnedOrder.length &&
        order.every((key, index) => key === pinnedOrder[index])
      )
        return { kind: "none" };
      return { kind: "pin", pinnedAt: pinnedSlot(order, input.pinnedAt, id, input.now) };
    }
  }
}

/** The chat as it will be once a drop on `shelf` is saved, to show it there meanwhile. */
export function withDrop<
  T extends Pick<Chat, "pinnedAt" | "snoozedUntil" | "settledAt" | "returnedAt">,
>(chat: T, shelf: DropShelf, at: number, pinnedAt?: number): T {
  const awake = { ...chat, snoozedUntil: null };
  if (shelf === "settled") return { ...awake, pinnedAt: null, settledAt: at };
  if (shelf === "pinned") return { ...awake, settledAt: null, pinnedAt: pinnedAt ?? at };
  return { ...awake, settledAt: null, pinnedAt: null, returnedAt: at };
}

/** A `pinnedAt` between its neighbours', in whole milliseconds as the relay keeps them. */
export function pinnedSlot(
  order: readonly string[],
  pinnedAt: ReadonlyMap<string, number>,
  id: string,
  now: number,
): ReadonlyMap<string, number> {
  const index = order.indexOf(id);
  const before = index > 0 ? pinnedAt.get(order[index - 1]!) : undefined;
  const after = pinnedAt.get(order[index + 1] ?? "");
  if (after === undefined) return new Map([[id, Math.max(now, (before ?? 0) + 1)]]);
  if (before === undefined) return new Map([[id, after - 1]]);
  if (after - before > 1) return new Map([[id, Math.floor((before + after) / 2)]]);
  // No millisecond left between them: number them all again, in order.
  const base = Math.min(...order.flatMap((key) => pinnedAt.get(key) ?? []));
  return new Map(order.map((key, i) => [key, base + i]));
}

export type SweepAction = "settle" | "unsettle" | "unsnooze";

export function sweepIds(
  orderedIds: readonly string[],
  originId: string,
  targetId: string,
  canApply: (id: string) => boolean,
): string[] {
  const origin = orderedIds.indexOf(originId);
  const target = orderedIds.indexOf(targetId);
  if (origin === -1 || target === -1) return [];
  return orderedIds.slice(Math.min(origin, target), Math.max(origin, target) + 1).filter(canApply);
}

export function chatIdAtY(list: HTMLElement, y: number): string | null {
  const viewport = list.closest('[data-slot="scroll-area-viewport"]')?.getBoundingClientRect();
  const visibleY = viewport ? Math.min(Math.max(y, viewport.top), viewport.bottom - 1) : y;
  let id: string | null = null;
  for (const row of list.querySelectorAll<HTMLElement>("li[data-chat-item]")) {
    if (id !== null && row.getBoundingClientRect().top > visibleY) break;
    id = row.dataset.chatItem ?? null;
  }
  return id;
}

export function restrictBelowLabel(
  { transform, containerNodeRect, draggingNodeRect }: Parameters<Modifier>[0],
  offset: number,
) {
  if (!containerNodeRect || !draggingNodeRect) return transform;
  const minimumY = containerNodeRect.top + offset - draggingNodeRect.top;
  return transform.y < minimumY ? { ...transform, y: minimumY } : transform;
}

type CollisionArgs = Parameters<CollisionDetection>[0];
type Collisions = ReturnType<CollisionDetection>;
type BoundarySide = "pinned" | "active";

const markerNode = (args: CollisionArgs, marker: ListMarker) =>
  args.droppableContainers.find((container) => container.id === markerId(marker))?.node;

const boundaryLabelRect = (args: CollisionArgs) =>
  markerNode(args, "pinned-divider")
    ?.current?.querySelector(".sidebar-drag-boundary-label")
    ?.getBoundingClientRect();

function isAboveShelves(args: CollisionArgs, y: number): boolean {
  const firstShelf = markerNode(args, "snoozed-header") ?? markerNode(args, "settled-header");
  const top = firstShelf?.current?.getBoundingClientRect().top;
  return top !== undefined && y < top;
}

function createBoundaryTracker(activationY: number | null | undefined) {
  let previousY = activationY;
  let side: BoundarySide | undefined;
  return function sideAfterMovingTo(
    pointer: { x: number; y: number },
    boundary: DOMRect,
    from: ChatShelf,
  ): BoundarySide | null {
    side ??= from === "pinned" ? "pinned" : "active";
    const movement = pointer.y - (previousY ?? pointer.y);
    previousY = pointer.y;
    if (pointer.x < boundary.left || pointer.x > boundary.right) return null;
    if (movement < 0 && pointer.y <= boundary.bottom) side = "pinned";
    else if (movement > 0 && pointer.y >= boundary.top) side = "active";
    return side;
  };
}

export function createCollisionDetection(
  isValidTarget: (id: string) => boolean,
  options: { items?: readonly ListItem[]; activationY?: number | null } = {},
): CollisionDetection {
  const validity = new Map<string, boolean>();
  const shelves = new Map<string, DropShelf | null>();
  const sideAfterMovingTo = createBoundaryTracker(options.activationY);

  const shelfUnder = (items: readonly ListItem[], activeId: string, id: string) => {
    if (!shelves.has(id)) shelves.set(id, dropTarget(items, activeId, id)?.shelf ?? null);
    return shelves.get(id);
  };

  const preferBoundarySide = (args: CollisionArgs, collisions: Collisions): Collisions => {
    const { items } = options;
    const { active, pointerCoordinates: pointer } = args;
    const dragged = items?.find((item) => item.kind === "chat" && item.id === active.id);
    if (!items || !pointer || dragged?.kind !== "chat") return collisions;
    const boundary = boundaryLabelRect(args);
    const side = boundary && sideAfterMovingTo(pointer, boundary, dragged.shelf);
    if (!side || (side === "active" && !isAboveShelves(args, pointer.y))) return collisions;
    const target = collisions.find(({ id }) => shelfUnder(items, dragged.id, String(id)) === side);
    return target ? [target, ...collisions.filter((c) => c !== target)] : collisions;
  };

  return (args) => {
    const collisions = preferBoundarySide(args, closestCenter(args));
    const nearest = collisions[0];
    if (!nearest || nearest.id === args.active.id) return collisions;
    const id = String(nearest.id);
    const valid = validity.get(id) ?? isValidTarget(id);
    validity.set(id, valid);
    return valid ? collisions : collisions.filter((collision) => collision.id === args.active.id);
  };
}

const CARD_HEIGHT = 82;
const SLIM_HEIGHT = 36;
const HEADER_HEIGHT = 32;
const ROW_GAP = 1;

const stationary = { x: 0, y: 0, scaleX: 1, scaleY: 1 };
const hidden = { ...stationary, scaleY: 0 };
type Layout = Parameters<SortingStrategy>[0];
type Rects = Layout["rects"];
type RowHeights = { card: number; slim: number; label: number };

type SortingInput = {
  items: readonly ListItem[];
  activeOrder: readonly string[];
  settledOrder: readonly string[];
  settledExpanded: boolean;
  settledVisibleCount: number;
  openId: string | null;
  snoozedCount: number;
  boundaryLabelHeight: number;
};

function measureRowHeights({ items, boundaryLabelHeight }: SortingInput, rects: Rects): RowHeights {
  const heightsOf = (matches: (item: ListItem) => boolean) =>
    items.flatMap((item, index) => {
      const rect = rects[index];
      return matches(item) && rect ? [rect.height] : [];
    });
  const [card] = heightsOf((item) => item.kind === "chat" && isCard(item.shelf));
  const [slim] = heightsOf((item) => item.kind === "chat" && !isCard(item.shelf));
  const header = heightsOf(isShelfHeader).find((height) => height > 0);

  const headerScale = header && header / HEADER_HEIGHT;
  const scale =
    slim !== undefined ? slim / SLIM_HEIGHT : (headerScale ?? (card ?? CARD_HEIGHT) / CARD_HEIGHT);
  return {
    card: card ?? CARD_HEIGHT * scale,
    slim: slim ?? SLIM_HEIGHT * scale,
    label: boundaryLabelHeight * scale,
  };
}

function insertInOrder(rows: ChatItem[], dropped: ChatItem, order: readonly string[]) {
  const ranks = new Map(order.map((id, index) => [id, index]));
  const rankOf = (row: ChatItem) => ranks.get(row.id) ?? Number.POSITIVE_INFINITY;
  const next = rows.findIndex((row) => rankOf(row) > rankOf(dropped));
  const at = next < 0 ? rows.length : next;
  return [...rows.slice(0, at), dropped, ...rows.slice(at)];
}

function visibleSettled(input: SortingInput, dragged: ChatItem, target: DropTarget): ChatItem[] {
  if (!input.settledExpanded) return [];
  const { openId } = input;
  const order = input.settledOrder.filter((id) => id !== dragged.id || target.shelf === "settled");
  const firstPage = order.slice(0, input.settledVisibleCount);
  const openPastFirstPage = openId && order.includes(openId) && !firstPage.includes(openId);
  const ids = openPastFirstPage ? [...firstPage, openId] : firstPage;
  return ids.map((id) => ({ kind: "chat", id, shelf: "settled" }));
}

const markerItem = (marker: ListMarker): ListItem => ({ kind: "marker", marker });

function itemsAfterDrop(input: SortingInput, dragged: ChatItem, target: DropTarget): ListItem[] {
  const rowsOn = (shelf: ChatShelf) =>
    input.items.filter(
      (item): item is ChatItem =>
        item.kind === "chat" && item.id !== dragged.id && item.shelf === shelf,
    );
  const rowsAfterDrop = (shelf: DropShelf, order: readonly string[]) =>
    target.shelf === shelf
      ? insertInOrder(rowsOn(shelf), { ...dragged, shelf }, order)
      : rowsOn(shelf);
  const orPlaceholder = (rows: ChatItem[], placeholder: ListMarker) =>
    rows.length > 0 ? rows : [markerItem(placeholder)];

  const snoozed = rowsOn("snoozed");
  const showsSnoozedHeader = input.items.some(
    (item) => item.kind === "marker" && item.marker === "snoozed-header",
  );
  const othersSnoozed = dragged.shelf !== "snoozed" || input.snoozedCount > 1;
  const keepsSnoozedShelf = snoozed.length > 0 || (othersSnoozed && showsSnoozedHeader);

  return [
    markerItem("pinned-header"),
    ...rowsAfterDrop("pinned", target.pinnedOrder),
    markerItem("pinned-divider"),
    ...orPlaceholder(rowsAfterDrop("active", input.activeOrder), "active-placeholder"),
    ...(keepsSnoozedShelf ? [markerItem("snoozed-header"), ...snoozed] : []),
    markerItem("settled-header"),
    ...orPlaceholder(visibleSettled(input, dragged, target), "settled-placeholder"),
  ];
}

function heightAfterDrop(
  item: ListItem,
  measured: number | undefined,
  dragged: ChatItem,
  heights: RowHeights,
): number {
  if (item.kind === "marker") {
    if (item.marker === "pinned-header" || item.marker === "pinned-divider") return heights.label;
    return isShelfHeader(item) ? (measured ?? heights.slim) : heights.slim;
  }
  const usual = isCard(item.shelf) ? heights.card : heights.slim;
  const changesShape = item.id === dragged.id && isCard(item.shelf) !== isCard(dragged.shelf);
  return changesShape ? usual : (measured ?? usual);
}

function spaceAboveBottomShelves(
  items: readonly ListItem[],
  rects: Rects,
  heights: readonly number[],
): number {
  const firstShelf = items.findIndex(isShelfHeader);
  const shelf = rects[firstShelf];
  const above = rects[firstShelf - 1];
  const last = rects.at(-1);
  if (!shelf || !above || !last || shelf.top <= above.bottom + ROW_GAP) return 0;
  const contentHeight = heights.reduce((sum, height) => sum + height + ROW_GAP, -ROW_GAP);
  return Math.max(0, last.bottom - rects[0]!.top - contentHeight);
}

function transformsAfterDrop(
  input: SortingInput,
  indices: ReadonlyMap<string, number>,
  { rects, activeIndex, overIndex }: Layout,
): ReturnType<SortingStrategy>[] {
  const { items } = input;
  const dragged = items[activeIndex];
  const over = items[overIndex] ?? dragged;
  if (dragged?.kind !== "chat" || !over || !rects[0]) return [];
  const target = dropTarget(items, dragged.id, listItemId(over));
  if (!target) return [];

  const projected = itemsAfterDrop(input, dragged, target);
  const rowHeights = measureRowHeights(input, rects);
  const rectOf = (item: ListItem) => rects[indices.get(listItemId(item)) ?? -1];
  const heights = projected.map((item) =>
    heightAfterDrop(item, rectOf(item)?.height, dragged, rowHeights),
  );

  const transforms = items.map(() => hidden);
  let top = rects[0].top;
  let shelfSpace = spaceAboveBottomShelves(items, rects, heights);
  for (const [position, item] of projected.entries()) {
    if (isShelfHeader(item)) {
      top += shelfSpace;
      shelfSpace = 0;
    }
    const index = indices.get(listItemId(item));
    const rect = rectOf(item);
    if (index !== undefined && rect) transforms[index] = { ...stationary, y: top - rect.top };
    top += heights[position]! + ROW_GAP;
  }
  transforms[activeIndex] = stationary;
  return transforms;
}

export function createSortingStrategy(input: SortingInput): SortingStrategy {
  const indices = new Map(input.items.map((item, index) => [listItemId(item), index]));
  let previous: Pick<Layout, "rects" | "activeIndex" | "overIndex"> | undefined;
  let transforms: ReturnType<SortingStrategy>[] = [];
  return (args) => {
    if (
      previous?.rects !== args.rects ||
      previous.activeIndex !== args.activeIndex ||
      previous.overIndex !== args.overIndex
    ) {
      previous = args;
      transforms = transformsAfterDrop(input, indices, args);
    }
    return transforms[args.index] ?? stationary;
  };
}
