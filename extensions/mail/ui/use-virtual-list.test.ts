// @vitest-environment jsdom
import { WORKSPACE_GAP } from "@otter/ui/lib/workspace";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { MessageSummary } from "../client/types";
import { useVirtualList } from "./use-virtual-list";
import { listEntries } from "./virtual-list";

vi.mock("@otter/otter-web/extension-kit/theme/interface-settings", () => ({
  FULL_WIDTH_ROWS: {},
  useInterfaceToggle: () => false,
}));

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function list(count: number, grouped: boolean) {
  const messages = Array.from(
    { length: count },
    (_, i) => ({ id: String(i), date: 0 }) as MessageSummary,
  );
  const { entries } = listEntries(messages, "account", grouped, new Set());
  const viewport = document.createElement("div");
  Object.defineProperty(viewport, "clientHeight", { value: 1000 });
  const input = {
    entries,
    accountId: "account",
    expanded: new Set<string>(),
    scope: "inbox",
    scrollRef: { current: viewport },
    keyboardNavRef: { current: false },
  };
  const { result, rerender } = renderHook(
    (selectedKey: string | null) => useVirtualList({ ...input, selectedKey }),
    { initialProps: null as string | null },
  );
  const select = (index: number) => {
    input.keyboardNavRef.current = true;
    rerender(entries[index].key);
  };
  return { viewport, result, select };
}

it.each([WORKSPACE_GAP, 36 + 2 * WORKSPACE_GAP])(
  "keeps jumps beyond mounted rows clear of the bottom %ipx",
  (clearance) => {
    const { viewport, select } = list(200, false);
    viewport.style.scrollPaddingBottom = clearance + "px";
    select(155);
    const cardHeight = 62 + WORKSPACE_GAP;
    expect(viewport.scrollTop).toBe(156 * (cardHeight + WORKSPACE_GAP) - (1000 - clearance));
  },
);

it("uses the mounted message's own bounds when day headings precede it", () => {
  const { viewport, result, select } = list(1, true);
  const group = document.createElement("div");
  const row = document.createElement("button");
  row.dataset.messageRow = "";
  row.scrollIntoView = vi.fn();
  group.append(row);
  viewport.append(document.createElement("section"), group);
  result.current.listInnerRef.current = viewport;
  select(1);
  expect(row.scrollIntoView).toHaveBeenCalledWith({ block: "nearest", behavior: "instant" });
});
