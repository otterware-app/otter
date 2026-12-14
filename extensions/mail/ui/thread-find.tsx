import { useEffect, useRef, useState, type RefObject } from "react";
import { ChevronDownIcon, ChevronUpIcon, SearchIcon, XIcon } from "lucide-react";
import { IconButton } from "@otter/ui/components/button";

const FIND_HIGHLIGHT = "otter-find";
const ACTIVE_HIGHLIGHT = "otter-find-active";
const STYLE_ATTR = "data-otter-find-style";
const HIGHLIGHT_CSS = `
::highlight(${FIND_HIGHLIGHT}) {
  background-color: rgba(250, 204, 21, 0.36);
  color: inherit;
}
::highlight(${ACTIVE_HIGHLIGHT}) {
  background-color: rgba(245, 158, 11, 0.82);
  color: #111;
}
`;

type MatchHit = {
  doc: Document;
  iframe: HTMLIFrameElement | null;
  range: Range;
};

type HighlightRegistry = {
  set: (name: string, highlight: unknown) => void;
  delete: (name: string) => void;
};

function registryOf(doc: Document): HighlightRegistry | null {
  const win = doc.defaultView as (Window & { CSS?: { highlights?: HighlightRegistry } }) | null;
  return win?.CSS?.highlights ?? null;
}

function makeHighlight(doc: Document, ranges: Range[]): unknown {
  const win = doc.defaultView as (Window & { Highlight?: new (...r: Range[]) => unknown }) | null;
  const Ctor = win?.Highlight;
  return Ctor ? new Ctor(...ranges) : null;
}

function ensureStyle(doc: Document) {
  if (doc.head?.querySelector(`style[${STYLE_ATTR}]`)) return;
  const style = doc.createElement("style");
  style.setAttribute(STYLE_ATTR, "1");
  style.textContent = HIGHLIGHT_CSS;
  doc.head?.appendChild(style);
}

function clearHighlights(docs: Iterable<Document>) {
  for (const doc of docs) {
    const reg = registryOf(doc);
    if (!reg) continue;
    reg.delete(FIND_HIGHLIGHT);
    reg.delete(ACTIVE_HIGHLIGHT);
  }
}

function collectMatches(
  root: Node,
  doc: Document,
  iframe: HTMLIFrameElement | null,
  needle: string,
  out: MatchHit[],
) {
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      const tag = parent.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "TEXTAREA") {
        return NodeFilter.FILTER_REJECT;
      }
      if (parent.closest("[data-otter-find-bar]")) return NodeFilter.FILTER_REJECT;
      return node.nodeValue?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });
  let current = walker.nextNode();
  while (current) {
    const text = current.nodeValue ?? "";
    const lower = text.toLowerCase();
    let idx = lower.indexOf(needle);
    while (idx !== -1) {
      const range = doc.createRange();
      range.setStart(current, idx);
      range.setEnd(current, idx + needle.length);
      out.push({ doc, iframe, range });
      idx = lower.indexOf(needle, idx + needle.length);
    }
    current = walker.nextNode();
  }
}

function scrollHitIntoView(hit: MatchHit, viewport: HTMLElement | null) {
  const rect = hit.range.getBoundingClientRect();
  if (!viewport) {
    hit.range.startContainer.parentElement?.scrollIntoView({ block: "center", behavior: "smooth" });
    return;
  }
  const viewportRect = viewport.getBoundingClientRect();
  const topInViewport = hit.iframe
    ? hit.iframe.getBoundingClientRect().top + rect.top - viewportRect.top
    : rect.top - viewportRect.top;
  const covered = parseFloat(getComputedStyle(viewport).scrollPaddingBottom) || 0;
  const visibleHeight = Math.max(0, viewport.clientHeight - covered);
  const targetScrollTop = viewport.scrollTop + topInViewport - visibleHeight / 2 + rect.height / 2;
  viewport.scrollTo({ top: Math.max(0, targetScrollTop), behavior: "smooth" });
}

export function ThreadFindBar({
  open,
  onClose,
  containerRef,
  viewportRef,
}: {
  open: boolean;
  onClose: () => void;
  containerRef: RefObject<HTMLElement | null>;
  viewportRef: RefObject<HTMLDivElement | null>;
}) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [matchCount, setMatchCount] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const hitsRef = useRef<MatchHit[]>([]);
  const touchedDocsRef = useRef<Set<Document>>(new Set());

  useEffect(() => {
    if (!open) {
      clearHighlights(touchedDocsRef.current);
      touchedDocsRef.current.clear();
      hitsRef.current = [];
      return;
    }
    const timer = setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    const docs = touchedDocsRef.current;
    clearHighlights(docs);
    docs.clear();
    hitsRef.current = [];

    const needle = query.trim().toLowerCase();
    const root = containerRef.current;
    if (!open || !needle || !root) {
      setMatchCount(0);
      setActiveIndex(0);
      return;
    }

    const hits: MatchHit[] = [];
    const hostDoc = root.ownerDocument;
    collectMatches(root, hostDoc, null, needle, hits);
    docs.add(hostDoc);

    const iframes = root.querySelectorAll("iframe");
    for (const iframe of iframes) {
      try {
        const frameDoc = iframe.contentDocument;
        if (!frameDoc?.body) continue;
        docs.add(frameDoc);
        collectMatches(frameDoc.body, frameDoc, iframe, needle, hits);
      } catch {
        // Cross-origin frame: skip.
      }
    }

    hitsRef.current = hits;
    setMatchCount(hits.length);
    setActiveIndex(0);

    const byDoc = new Map<Document, Range[]>();
    for (const hit of hits) {
      const list = byDoc.get(hit.doc) ?? [];
      list.push(hit.range);
      byDoc.set(hit.doc, list);
    }
    for (const [doc, ranges] of byDoc) {
      ensureStyle(doc);
      const reg = registryOf(doc);
      const hl = makeHighlight(doc, ranges);
      if (reg && hl) reg.set(FIND_HIGHLIGHT, hl);
    }

    const first = hits[0];
    if (first) {
      const reg = registryOf(first.doc);
      const hl = makeHighlight(first.doc, [first.range]);
      if (reg && hl) reg.set(ACTIVE_HIGHLIGHT, hl);
      scrollHitIntoView(first, viewportRef.current);
    }

    return () => {
      clearHighlights(docs);
    };
  }, [open, query, containerRef, viewportRef]);

  const jump = (delta: number) => {
    const hits = hitsRef.current;
    if (hits.length === 0) return;
    const nextIdx = (activeIndex + delta + hits.length) % hits.length;
    setActiveIndex(nextIdx);
    for (const doc of touchedDocsRef.current) {
      registryOf(doc)?.delete(ACTIVE_HIGHLIGHT);
    }
    const target = hits[nextIdx];
    if (!target) return;
    ensureStyle(target.doc);
    const reg = registryOf(target.doc);
    const hl = makeHighlight(target.doc, [target.range]);
    if (reg && hl) reg.set(ACTIVE_HIGHLIGHT, hl);
    scrollHitIntoView(target, viewportRef.current);
  };

  if (!open) return null;

  return (
    <div
      data-otter-find-bar=""
      className="flex shrink-0 items-center justify-end border-b border-border/50 px-4 py-1.5"
    >
      <div className="flex w-72 max-w-full items-center gap-1.5 rounded-pill bg-accent-surface px-3 py-1 transition-colors focus-within:bg-secondary">
        <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
        <input
          ref={inputRef}
          type="text"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          autoComplete="off"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            } else if (e.key === "Enter") {
              e.preventDefault();
              jump(e.shiftKey ? -1 : 1);
            }
          }}
          placeholder="Find in conversation"
          aria-label="Find in conversation"
          className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-placeholder"
        />
        {query.trim() ? (
          <span className="shrink-0 tabular-nums text-xs text-muted-foreground">
            {matchCount === 0 ? "0 / 0" : `${activeIndex + 1} / ${matchCount}`}
          </span>
        ) : null}
        <IconButton
          label="Previous match"
          disabled={matchCount === 0}
          onClick={() => jump(-1)}
          className="size-6 shrink-0"
        >
          <ChevronUpIcon className="size-3.5" />
        </IconButton>
        <IconButton
          label="Next match"
          disabled={matchCount === 0}
          onClick={() => jump(1)}
          className="size-6 shrink-0"
        >
          <ChevronDownIcon className="size-3.5" />
        </IconButton>
        <IconButton label="Close find" onClick={onClose} className="size-6 shrink-0">
          <XIcon className="size-3.5" />
        </IconButton>
      </div>
    </div>
  );
}
