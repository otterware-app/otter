export function selectedMatch(matches: readonly string[], selected: string | null) {
  const at = selected ? Math.max(matches.indexOf(selected), 0) : 0;
  return { at, turnId: matches[at] };
}

export function adjacentMatch(matches: readonly string[], at: number, step: 1 | -1) {
  if (!matches.length) return null;
  return matches[(at + step + matches.length) % matches.length];
}

export function turnOffset({
  top,
  height,
  offset,
  above,
  bottom,
}: {
  top: number;
  height: number;
  offset: number;
  above: number;
  bottom: number;
}) {
  const next =
    height > bottom - above || top < offset + above
      ? top - above
      : Math.max(offset, top + height - bottom);
  return Math.max(0, next);
}
