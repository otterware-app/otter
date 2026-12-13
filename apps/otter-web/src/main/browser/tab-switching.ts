import { panelTabs, type BrowserTab } from "@otter/browser/ui/store";

export const HOME = "home";

export type Switching = { order: string[]; selectedId: string };

export function stripIds(tabs: BrowserTab[], chatId: string | undefined, full = false) {
  const ids = panelTabs(tabs).map((tab) => tab.id);
  if (chatId) for (const tab of tabs) if (tab.chatId === chatId) ids.push(tab.id);
  if (full) ids.push(HOME);
  return ids;
}

export function remainingChoices(choice: Switching | null, open: string[]): Switching | null {
  if (!choice || !open.includes(choice.selectedId)) return null;
  const order = choice.order.filter((id) => open.includes(id));
  if (order.length < 2) return null;
  return order.length === choice.order.length ? choice : { ...choice, order };
}

export function stepTabs(
  current: Switching | null,
  recent: string[],
  open: string[],
  back: boolean,
): Switching | null {
  if (open.length < 2) return null;
  const choice = remainingChoices(current, open);
  const order = choice?.order ?? [
    ...recent.filter((id) => open.includes(id)),
    ...open.filter((id) => !recent.includes(id)),
  ];
  const index = choice ? order.indexOf(choice.selectedId) : 0;
  return { order, selectedId: order[(index + (back ? -1 : 1) + order.length) % order.length]! };
}
