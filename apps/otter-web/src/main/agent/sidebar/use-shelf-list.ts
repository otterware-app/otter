import { useState } from "react";
import { sameItems, shelfItems, type ChatShelves } from "./shelf-items";

const SETTLED_FIRST = 10;
const SETTLED_PAGE = 25;

export function useShelfList(shelves: ChatShelves, chatId: string) {
  const [settledShown, setSettledShown] = useState(SETTLED_FIRST);
  const [snoozedOpen, setSnoozedOpen] = useState(false);
  const [settledOpen, setSettledOpen] = useState(false);

  const {
    items: fresh,
    visibleSettled,
    hiddenSettled,
  } = shelfItems(shelves, chatId, snoozedOpen, settledOpen, settledShown);
  // DndContext needs stable identities while status text changes beneath a drag.
  const [kept, setKept] = useState(fresh);
  const items = sameItems(kept, fresh) ? kept : fresh;
  if (items !== kept) setKept(items);

  return {
    items,
    shelves,
    chatId,
    settledOpen,
    snoozedOpen,
    settledShown,
    visibleSettled,
    moreCount: Math.min(hiddenSettled, SETTLED_PAGE),
    showMore: () => setSettledShown((n) => n + SETTLED_PAGE),
    toggleSnoozed: () => setSnoozedOpen((open) => !open),
    toggleSettled: () => setSettledOpen((open) => !open),
  };
}
export type ShelfList = ReturnType<typeof useShelfList>;
