import type { Page, PaletteGroup } from "./groups";

export function paletteRows(groups: PaletteGroup[]) {
  let index = 0;
  return groups.map((group) => ({
    ...group,
    items: group.items.map((item) => ({
      key: JSON.stringify([group.id, item.id]),
      index: index++,
      item,
    })),
  }));
}

export function paletteKey(
  event: Pick<KeyboardEvent, "key" | "isComposing" | "defaultPrevented">,
  page: Page,
  query: string,
) {
  if (event.defaultPrevented || event.isComposing) return;
  switch (event.key) {
    case "ArrowDown":
      return "next";
    case "ArrowUp":
      return "previous";
    case "Enter":
      return "execute";
    case "Escape":
      return "close";
    case "Tab":
      return "keep-focus";
    case "Backspace":
      if (!query && page !== "root") return "back";
  }
}
