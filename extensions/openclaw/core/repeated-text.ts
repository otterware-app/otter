export function withoutPrefix(prefix: string, text: string): string | null {
  const base = prefix.trimEnd();
  if (!base || !text.startsWith(base)) return null;
  const rest = text.slice(base.length);
  const cutsThroughAWord = base === prefix && /[a-zA-Z0-9]$/.test(base) && /^[a-z0-9]/.test(rest);
  if (cutsThroughAWord) return null;
  return rest.startsWith("\n") && rest.trim() ? rest.replace(/^\n+/, "") : rest.trimStart();
}

const trailingRuns = (texts: string[]): string[][] => {
  const written = texts.filter(Boolean);
  return written.map((_, start) => written.slice(start));
};

function withoutAll(prefixes: string[], text: string): string | null {
  let rest = text;
  for (const prefix of prefixes) {
    const next = withoutPrefix(prefix, rest);
    if (!next) return next;
    rest = next;
  }
  return rest;
}

export function withoutShownTexts(shown: string[], text: string): string {
  for (const run of trailingRuns(shown)) {
    const rest = withoutAll(run, text);
    if (rest !== null) return rest;
  }
  return text;
}

function endsWithin(run: string[], text: string): boolean {
  let rest = text;
  for (const shown of run) {
    if (shown.startsWith(rest.trimStart())) return true;
    const next = withoutPrefix(shown, rest);
    if (next === null) return false;
    rest = next;
  }
  return false;
}

export function isPartOfShownTexts(shown: string[], text: string): boolean {
  return Boolean(text.trim()) && trailingRuns(shown).some((run) => endsWithin(run, text));
}
