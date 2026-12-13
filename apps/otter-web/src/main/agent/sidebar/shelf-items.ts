import { type Conversation } from "@otter/client/agents/chat-store";
import { type ChatShelf } from "@otter/client/agents/chat-shelves";
import { withDrop, type DropShelf, type ListItem, type ListMarker } from "./drag";

export type ChatShelves = Record<ChatShelf, Conversation[]>;
export type PendingDrop = {
  id: string;
  shelf: DropShelf;
  at: number;
  pinnedAt: ReadonlyMap<string, number>;
};

export function previewDrop(conversations: Conversation[], held: PendingDrop | null) {
  return held === null
    ? conversations
    : conversations.map((c) =>
        c.id === held.id
          ? withDrop(c, held.shelf, held.at, held.pinnedAt.get(c.id))
          : held.pinnedAt.has(c.id)
            ? { ...c, pinnedAt: held.pinnedAt.get(c.id)! }
            : c,
      );
}

const chatItems = (list: Conversation[], shelf: ChatShelf): ListItem[] =>
  list.map((c) => ({ kind: "chat", id: c.id, shelf }));
const marker = (name: ListMarker): ListItem => ({ kind: "marker", marker: name });

export function shelfItems(
  shelves: ChatShelves,
  chatId: string,
  snoozedOpen: boolean,
  settledOpen: boolean,
  settledShown: number,
) {
  const settled = settledOpen
    ? shelves.settled.filter((c, i) => i < settledShown || c.id === chatId)
    : [];
  const hiddenSettled = settledOpen ? shelves.settled.length - settled.length : 0;
  const noChats = Object.values(shelves).every((list) => list.length === 0);
  const items: ListItem[] = noChats
    ? []
    : [
        marker("pinned-header"),
        ...chatItems(shelves.pinned, "pinned"),
        marker("pinned-divider"),
        marker("active-placeholder"),
        ...chatItems(shelves.active, "active"),
        ...(shelves.snoozed.length > 0
          ? [
              marker("snoozed-header"),
              ...(snoozedOpen ? chatItems(shelves.snoozed, "snoozed") : []),
            ]
          : []),
        marker("settled-header"),
        marker("settled-placeholder"),
        ...chatItems(settled, "settled"),
      ];

  return { items, hiddenSettled, visibleSettled: settled.length };
}

export function sameItems(a: ListItem[], b: ListItem[]) {
  return (
    a.length === b.length &&
    a.every((item, index) => {
      const next = b[index]!;
      return item.kind === "chat"
        ? next.kind === "chat" && item.id === next.id && item.shelf === next.shelf
        : next.kind === "marker" && item.marker === next.marker;
    })
  );
}
