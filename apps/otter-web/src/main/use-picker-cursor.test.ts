import { expect, it } from "vite-plus/test";
import { cursorIndex, moveCursor } from "./use-picker-cursor";

it("opens on the current choice even after filtering a previous list", () => {
  expect(cursorIndex(["first", "current", "last"], undefined, "current")).toBe(1);
  expect(cursorIndex(["current"], "gone", "current")).toBe(0);
});

it("keeps the same option through reordering and falls back when it disappears", () => {
  expect(cursorIndex(["second", "first"], "second", "first")).toBe(0);
  expect(cursorIndex(["third", "first"], "second", "first")).toBe(1);
  expect(cursorIndex([null, "third"], "second", null)).toBe(1);
});

it("wraps around disabled agents and the Add action", () => {
  const rows = ["a", null, "b", ""];
  expect(moveCursor(rows, 0, 1)).toBe("b");
  expect(moveCursor(rows, 0, -1)).toBe("");
  expect(moveCursor(rows, 3, 1)).toBe("a");
  expect(moveCursor(rows, 2, -1)).toBe("a");
  expect(cursorIndex(rows, "", "a")).toBe(3);
});

it("has no active descendant when no items are available", () => {
  expect(cursorIndex([], "gone", undefined)).toBe(-1);
  expect(moveCursor([], -1, 1)).toBeUndefined();
  expect(moveCursor([null, null], -1, -1)).toBeUndefined();
});
