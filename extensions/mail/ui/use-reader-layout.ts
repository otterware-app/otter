import { useLatest } from "@otter/client/use-latest";
import { useLayoutEffect, useRef, useState } from "react";
import { useObservedWidth } from "@otter/otter-web/extension-kit/use-width";
import type { MailLabel } from "../client/types.ts";

function bandLayout(w: { reader: number; leading: number; actions: number; title: number }) {
  return {
    compactActions: w.reader < 36 * 16,
    titleInBand: w.reader - 3.75 * 16 - w.leading - w.actions >= w.title,
    summaryFits: w.reader >= 48 * 16 + 16 * 16 + 2 * 16,
  };
}

export function useReaderLayout(titleKey: string, labels: MailLabel[] | undefined) {
  // The band adapts to the reader's width (panels open → narrow): secondary
  // actions fold into "…" below 36rem. Measured in JS because the "…" menu
  // renders outside this element.
  // Only what the widths decide is state: the reader re-renders when that changes, not on
  // every frame of a panel sliding beside it.
  const widths = useRef({ reader: 0, leading: 0, actions: 0, title: 0 });
  const [band, setBand] = useState({
    compactActions: false,
    titleInBand: false,
    summaryFits: false,
  });
  const relayout = () => {
    if (widths.current.reader <= 0) return;
    setBand((prev) => {
      const next = bandLayout(widths.current);
      return next.compactActions === prev.compactActions &&
        next.titleInBand === prev.titleInBand &&
        next.summaryFits === prev.summaryFits
        ? prev
        : next;
    });
  };
  const readerRef = useObservedWidth((w) => {
    widths.current.reader = w;
    relayout();
  }, Infinity);
  const leadingRef = useObservedWidth((w) => {
    widths.current.leading = w;
    relayout();
  }, 0);
  const actionsRef = useObservedWidth((w) => {
    widths.current.actions = w;
    relayout();
  }, 0);
  // Read title width only when title inputs change instead of forcing layout on every render.
  const titleMeasureRef = useRef<HTMLDivElement>(null);
  const relayoutRef = useLatest(relayout);
  /* oxlint-disable react/exhaustive-effect-dependencies -- Re-measure title width only when subject/labels change. */
  useLayoutEffect(() => {
    if (!titleMeasureRef.current) return;
    widths.current.title = titleMeasureRef.current.offsetWidth;
    relayoutRef.current();
  }, [titleKey, labels, relayoutRef]);
  /* oxlint-enable react/exhaustive-effect-dependencies */

  return { ...band, readerRef, leadingRef, actionsRef, titleMeasureRef };
}
