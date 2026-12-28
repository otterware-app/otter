import { expect, it } from "vite-plus/test";
import { adjacentKey } from "./navigation";

const keys = ["a:shared", "b:shared", "a:other"];

it("moves through the rows and stops at the ends", () => {
  expect(adjacentKey(keys, "a:shared", 1)).toBe("b:shared");
  expect(adjacentKey(keys, "a:other", -1)).toBe("b:shared");
  expect(adjacentKey(keys, "a:shared", -1)).toBe("a:shared");
  expect(adjacentKey(keys, "a:other", 1)).toBe("a:other");
});

it("enters at either edge when the current task is filtered out", () => {
  expect(adjacentKey(keys, "b:removed", 1)).toBe("a:shared");
  expect(adjacentKey(keys, null, -1)).toBe("a:other");
  expect(adjacentKey([], "a:shared", -1)).toBeUndefined();
});
