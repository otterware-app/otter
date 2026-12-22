// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { createSidebarListMotion } from "./motion";

const ROW = 40;
let list: HTMLUListElement;
let shown: boolean;
let reduced: boolean;
let animations: {
  row: string;
  clone: boolean;
  from: string;
  opacity: unknown;
  cancel: ReturnType<typeof vi.fn>;
  finish: () => void;
  progress: number;
}[];

const rowOf = (id: string) =>
  [...list.children].find((node) => node.id === id) as HTMLElement | undefined;
const liveRows = () => [...list.children].filter((node) => !node.hasAttribute("aria-hidden"));

function setRows(...ids: string[]) {
  const nodes = ids.map((id) => {
    const node = rowOf(id) ?? Object.assign(document.createElement("li"), { id });
    node.dataset.chatItem = id;
    return node;
  });
  for (const node of liveRows()) if (!nodes.includes(node as HTMLElement)) node.remove();
  list.append(...nodes);
}
const takeAnimations = () => {
  const moves = animations.map(({ row, clone, from, opacity }) => ({
    row: clone ? `${row} leaving` : row,
    from,
    ...(opacity !== undefined && { opacity }),
  }));
  animations = [];
  return moves;
};

beforeEach(() => {
  shown = true;
  reduced = false;
  animations = [];
  list = document.body.appendChild(document.createElement("ul"));
  vi.stubGlobal("matchMedia", () => ({
    get matches() {
      return reduced;
    },
  }));
  list.getClientRects = () => (shown ? [{}] : []) as unknown as DOMRectList;
  const offset = vi.spyOn(HTMLElement.prototype, "offsetTop", "get");
  offset.mockImplementation(function (this: HTMLElement) {
    return liveRows().indexOf(this) * ROW;
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(ROW);
  Element.prototype.animate = function (this: HTMLElement, frames: unknown) {
    const [first, last] = frames as Record<string, unknown>[];
    const target = new EventTarget();
    const record = {
      row: this.id || this.textContent || "row",
      clone: this.hasAttribute("aria-hidden"),
      from: String(this.hasAttribute("aria-hidden") ? last!.transform : first!.transform),
      opacity: first!.opacity,
      cancel: vi.fn(),
      progress: 0,
      finish: () => target.dispatchEvent(new Event("finish")),
    };
    animations.push(record);
    return Object.assign(target, {
      cancel: record.cancel,
      playState: "running",
      effect: { getComputedTiming: () => ({ progress: record.progress }) },
    }) as unknown as Animation;
  };
});
afterEach(() => {
  list.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("glides the rows that moved, and fades in a new one with them", () => {
  setRows("a", "b");
  const motion = createSidebarListMotion(list);
  motion.update(true);
  expect(takeAnimations()).toEqual([]);

  setRows("b", "a", "c");
  motion.update(true);
  expect(takeAnimations()).toEqual([
    { row: "b", from: "translateY(40px)" },
    { row: "a", from: "translateY(-40px)" },
    { row: "c", from: "translateY(-40px)", opacity: 0 },
  ]);
});

it("fades out a clone of a removed row, taken away once it's gone", () => {
  setRows("a", "b", "c");
  const motion = createSidebarListMotion(list);
  motion.update(true);
  setRows("a", "c");
  motion.update(true);
  const [leaving] = animations;
  const clone = list.querySelector<HTMLElement>("[aria-hidden]")!;
  expect(clone.id).toBe("");
  expect(clone.dataset.chatItem).toBeUndefined();
  expect(clone.style.top).toBe("40px");
  expect(takeAnimations()).toEqual([
    { row: "row leaving", from: "translateY(0px)", opacity: 1 },
    { row: "c", from: "translateY(40px)" },
  ]);
  leaving!.finish();
  expect(clone.isConnected).toBe(false);
});

it("carries on from where a row still gliding is", () => {
  setRows("a", "b");
  const motion = createSidebarListMotion(list);
  motion.update(true);
  setRows("b", "a");
  motion.update(true);
  const [first] = animations;
  first!.progress = 0.75;
  takeAnimations();
  setRows("a", "b");
  motion.update(true);
  expect(first!.cancel).toHaveBeenCalled();
  expect(takeAnimations()).toEqual([{ row: "b", from: "translateY(-30px)" }]);
});

it("only glides released rows into place when motion is reduced or animation is off", () => {
  setRows("a", "b");
  const motion = createSidebarListMotion(list);
  motion.update(true);
  setRows("b", "a");
  motion.update(false);
  expect(takeAnimations()).toEqual([]);
  reduced = true;
  setRows("a", "b");
  motion.update(true);
  expect(takeAnimations()).toEqual([]);

  reduced = false;
  rowOf("a")!.getBoundingClientRect = () => ({ top: 15 }) as DOMRect;
  motion.release();
  motion.update(false);
  expect(takeAnimations()).toEqual([
    { row: "a", from: "translateY(15px)" },
    { row: "b", from: "translateY(-40px)" },
  ]);
});

it("starts over after the list was hidden, and does nothing once disposed", () => {
  setRows("a", "b");
  const motion = createSidebarListMotion(list);
  motion.update(true);
  shown = false;
  motion.update(true);
  shown = true;
  setRows("b", "a");
  motion.update(true);
  expect(takeAnimations()).toEqual([]);
  motion.dispose();
  setRows("a", "b");
  motion.update(true);
  expect(takeAnimations()).toEqual([]);
});
