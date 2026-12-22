type Block = { kind: "heading" | "paragraph" | "item" | "other" | "rule"; source: string };

const fenceOf = (line: string) => /^\s*(```|~~~)/.exec(line)?.[1];
const isHeading = (line: string) => /^#{1,6} /.test(line.trim());
const isRule = (line: string) => /^([-*_])(\s*\1){2,}\s*$/.test(line.trim());
const isItem = (line: string) => /^\s*([-*+]|\d{1,9}[.)]) /.test(line);
const isDivider = (line: string) => /^\s*\|[\s|:-]*-[\s|:-]*$/.test(line);
const indent = (line: string) => /^[ \t]*/.exec(line)![0].replace(/\t/g, "  ").length;

type ReadBlock = Block & { end: number };
type BlockReader = (lines: string[], start: number) => ReadBlock | null;

function endOfRun(lines: string[], from: number, goesOn: (line: string) => boolean): number {
  let end = from;
  while (end < lines.length && goesOn(lines[end])) end += 1;
  return end;
}

const linesBlock = (
  kind: Block["kind"],
  lines: string[],
  start: number,
  end: number,
): ReadBlock => ({ kind, source: lines.slice(start, end).join("\n"), end });

const readFence: BlockReader = (lines, start) => {
  const fence = fenceOf(lines[start]);
  if (!fence) return null;
  const closing = endOfRun(lines, start + 1, (line) => fenceOf(line) !== fence);
  return linesBlock("other", lines, start, closing + 1);
};

const readHeading: BlockReader = (lines, start) =>
  isHeading(lines[start]) ? { kind: "heading", source: lines[start].trim(), end: start + 1 } : null;

const readRule: BlockReader = (lines, start) =>
  isRule(lines[start]) ? { kind: "rule", source: lines[start].trim(), end: start + 1 } : null;

const readQuote: BlockReader = (lines, start) => {
  const end = endOfRun(lines, start, (line) => line.trim().startsWith(">"));
  return end > start ? linesBlock("other", lines, start, end) : null;
};

const readTable: BlockReader = (lines, start) => {
  const isRow = (line: string) => line.trim().startsWith("|");
  if (!isRow(lines[start]) || !isDivider(lines[start + 1] ?? "")) return null;
  return linesBlock("other", lines, start, endOfRun(lines, start + 2, isRow));
};

const readItem: BlockReader = (lines, start) => {
  if (!isItem(lines[start])) return null;
  const textIndent = indent(lines[start]) + 2;
  const startsBlock = (line: string) => isItem(line) || Boolean(fenceOf(line)) || isHeading(line);
  const continuesItem = (line: string) =>
    Boolean(line.trim()) && indent(line) >= textIndent && !startsBlock(line);
  return linesBlock("item", lines, start, endOfRun(lines, start + 1, continuesItem));
};

const BLOCK_READERS = [readFence, readHeading, readRule, readQuote, readTable, readItem];

function readBlock(lines: string[], start: number): ReadBlock | null {
  for (const read of BLOCK_READERS) {
    const block = read(lines, start);
    if (block) return block;
  }
  return null;
}

function blocksOf(source: string): Block[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const endParagraph = () => {
    if (paragraph.length) blocks.push({ kind: "paragraph", source: paragraph.join("\n") });
    paragraph = [];
  };
  let at = 0;
  while (at < lines.length) {
    const block = readBlock(lines, at);
    if (block || !lines[at].trim()) endParagraph();
    else paragraph.push(lines[at]);
    if (block) blocks.push(block);
    at = block?.end ?? at + 1;
  }
  endParagraph();
  return blocks;
}

/**
 * A reply as WhatsApp would show it, a bubble each, as Markdown: a paragraph, a list, a heading
 * with what follows it; code, a table, a quote or an image alone. Rules part bubbles and aren't drawn.
 */
export function replyBubbles(source: string): string[] {
  const bubbles: Block[][] = [];
  let heading: Block | null = null;
  for (const block of blocksOf(source)) {
    if (block.kind === "rule") continue;
    if (block.kind === "heading") {
      if (heading) bubbles.push([heading]);
      heading = block;
    } else if (!heading && block.kind === "item" && bubbles.at(-1)?.at(-1)?.kind === "item") {
      bubbles.at(-1)!.push(block);
    } else {
      bubbles.push(heading ? [heading, block] : [block]);
      heading = null;
    }
  }
  if (heading) bubbles.push([heading]);
  return bubbles.map((blocks) =>
    blocks.reduce(
      (text, block, i) =>
        i === 0
          ? block.source
          : `${text}${block.kind === "item" && blocks[i - 1].kind === "item" ? "\n" : "\n\n"}${block.source}`,
      "",
    ),
  );
}

/**
 * The bubbles of a reply still being written: the ones it has finished, so each comes in whole
 * and stays. The last waits for the next to start. A line being written that is still only a
 * list's marker or a rule's first marks isn't read: as a paragraph it would end the bubble
 * before it, and the item or rule it becomes take that bubble back.
 */
export function writtenBubbles(source: string): string[] {
  const line = source.slice(source.lastIndexOf("\n") + 1);
  const unsure = /^\s*([-*_ ]+|\+|\d{1,9}[.)]?)\s*$/.test(line);
  return replyBubbles(unsure ? source.slice(0, source.length - line.length) : source).slice(0, -1);
}
