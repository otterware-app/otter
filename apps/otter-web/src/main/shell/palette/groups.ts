import type { ReactNode } from "react";
import { matchScore, rankMatches, type PaletteSearchItem } from "@otter/shared/palette-search";

export type Page = "root" | "appearance" | "theme";

export type PaletteItem = PaletteSearchItem & {
  id: string;
  icon: ReactNode;
  trailing?: ReactNode;
  shortcut?: string;
  checked?: boolean;
  submenu?: Page;
  run?: () => void;
};

export type PaletteGroup = { id: string; label: string; items: PaletteItem[] };

export function commandKind(id: string) {
  const [kind] = id.split(":");
  // An installed command or search result starts with its private publisher.package ID.
  return kind.includes(".") ? "extension" : kind;
}

// Keep commands and the search action in place as mail and extension results arrive.
export function paletteGroups(
  query: string,
  local: PaletteGroup[],
  search?: PaletteGroup,
  results: PaletteGroup[] = [],
): PaletteGroup[] {
  const groups = local
    .map((group) => ({ ...group, items: rankMatches(group.items, query) }))
    .filter((group) => group.items.length > 0);
  if (!search || !query.trim()) return groups;

  const strong: { group: PaletteGroup; score: number }[] = [];
  const weak: PaletteGroup[] = [];
  for (const group of groups) {
    const score = matchScore(group.items[0]!, query);
    if (score >= 2) strong.push({ group, score });
    else weak.push(group);
  }
  const commands = strong.sort((a, b) => b.score - a.score).map(({ group }) => group);
  const searchFirst = /[:@"]/.test(query) || commands.length === 0;
  return searchFirst
    ? [search, ...commands, ...results, ...weak]
    : [...commands, search, ...results, ...weak];
}
