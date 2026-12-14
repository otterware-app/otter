import { useState } from "react";
import { useObservedWidth } from "@otter/otter-web/extension-kit/use-width";

function readerLayout(width: number) {
  return {
    compactActions: width < 36 * 16,
    summaryFits: width >= (48 + 16 + 2) * 16,
  };
}

export function useReaderLayout() {
  const [layout, setLayout] = useState(() => readerLayout(0));
  const readerRef = useObservedWidth((width) => {
    const next = readerLayout(width);
    if (next.compactActions !== layout.compactActions || next.summaryFits !== layout.summaryFits) {
      setLayout(next);
    }
  }, 0);
  return { ...layout, readerRef };
}
