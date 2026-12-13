export type PaletteSearchItem = { title: string; description?: string; keywords?: string };

const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u);

function scoreFor(query: string) {
  const needle = query.trim().toLowerCase();
  const typed = needle.split(/\s+/);
  const startsAWord = (list: string[]) =>
    typed.every((part) => list.some((word) => word.startsWith(part)));

  return (item: PaletteSearchItem) => {
    if (!needle) return 1;
    const title = item.title.toLowerCase();
    if (title.startsWith(needle)) return 4;
    if (startsAWord(words(title))) return 3;
    const rest = `${item.description ?? ""} ${item.keywords ?? ""}`;
    if (startsAWord(words(`${title} ${rest}`))) return 2;
    return `${title} ${rest.toLowerCase()}`.includes(needle) ? 1 : 0;
  };
}

export function matchScore(item: PaletteSearchItem, query: string): number {
  return scoreFor(query)(item);
}

export function rankMatches<T extends PaletteSearchItem>(items: T[], query: string): T[] {
  if (!query.trim()) return items;
  const score = scoreFor(query);
  return items
    .map((item) => ({ item, score: score(item) }))
    .filter((match) => match.score > 0)
    .sort((left, right) => right.score - left.score)
    .map((match) => match.item);
}
