import { expect, it } from "vite-plus/test";
import { adjacentTask } from "./navigation";

const tasks = [
  { provider: "a", id: "shared" },
  { provider: "b", id: "shared" },
  { provider: "a", id: "other" },
];

it("uses the ordered rows and matches both the provider and task ID", () => {
  expect(adjacentTask(tasks, "a:shared", 1)).toBe("b:shared");
  expect(adjacentTask(tasks, "a:other", -1)).toBe("b:shared");
  expect(adjacentTask(tasks.toReversed(), "a:other", 1)).toBe("b:shared");
});

it("enters at either edge when the selected task is filtered out and stops at the ends", () => {
  expect(adjacentTask(tasks, "b:removed", 1)).toBe("a:shared");
  expect(adjacentTask(tasks, null, -1)).toBe("a:other");
  expect(adjacentTask(tasks, "a:shared", -1)).toBe("a:shared");
  expect(adjacentTask(tasks, "a:other", 1)).toBe("a:other");
  expect(adjacentTask([], "a:shared", -1)).toBeUndefined();
});
