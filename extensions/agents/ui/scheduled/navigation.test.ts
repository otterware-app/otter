import { describe, expect, it } from "vite-plus/test";
import { taskShortcut } from "./navigation";

const tasks = [
  { provider: "a", id: "shared" },
  { provider: "b", id: "shared" },
  { provider: "a", id: "other" },
];
const down = {
  key: "ArrowDown",
  metaKey: false,
  altKey: false,
  ctrlKey: false,
  defaultPrevented: false,
};
const up = { ...down, key: "ArrowUp" };
const escape = { ...down, key: "Escape" };

describe("Scheduled task keyboard navigation", () => {
  it("uses the ordered rows and matches both the provider and task ID", () => {
    expect(taskShortcut(down, tasks, "a:shared", true)).toBe("b:shared");
    expect(taskShortcut(up, tasks, "a:other", true)).toBe("b:shared");
    expect(taskShortcut(down, tasks.toReversed(), "a:other", true)).toBe("b:shared");
  });

  it("enters at either edge when the selected task is filtered out and stops at the ends", () => {
    expect(taskShortcut(down, tasks, "b:removed", true)).toBe("a:shared");
    expect(taskShortcut(up, tasks, null, true)).toBe("a:other");
    expect(taskShortcut(up, tasks, "a:shared", true)).toBe("a:shared");
    expect(taskShortcut(down, tasks, "a:other", true)).toBe("a:other");
    expect(taskShortcut(up, [], "a:shared", true)).toBeUndefined();
  });

  it("keeps arrow shortcuts inside a split view and lets other handlers own shortcuts", () => {
    expect(taskShortcut(up, tasks, "a:other", false)).toBeUndefined();
    for (const modifier of ["metaKey", "altKey", "ctrlKey", "defaultPrevented"]) {
      expect(taskShortcut({ ...down, [modifier]: true }, tasks, "a:shared", true)).toBeUndefined();
    }
  });

  it("uses Escape to return to the list even when the current task is gone", () => {
    expect(taskShortcut(escape, tasks, "a:shared", true)).toBeNull();
    expect(taskShortcut(escape, [], "a:gone", false)).toBeNull();
    expect(taskShortcut(escape, tasks, null, true)).toBeUndefined();
    expect(
      taskShortcut({ ...escape, defaultPrevented: true }, tasks, "a:other", true),
    ).toBeUndefined();
  });
});
