import { describe, expect, it } from "vite-plus/test";
import { cursorIndex, moveCursor } from "../../use-picker-cursor";
import { paletteKey, paletteRows } from "./navigation";
import type { PaletteGroup } from "./groups";

const action = (id: string): PaletteGroup => ({
  id,
  label: id,
  items: [{ id: "same", icon: null, title: id }],
});

describe("Palette navigation", () => {
  it("keeps Enter on the same row when asynchronous groups insert an item with the same id", () => {
    const initial = paletteRows([action("search"), action("chats")]).flatMap(({ items }) => items);
    const chosen = moveCursor(
      initial.map(({ key }) => key),
      0,
      1,
    );
    const updated = paletteRows([
      action("search"),
      action("mail"),
      action("extension:drive"),
      action("chats"),
    ]).flatMap(({ items }) => items);
    const selected = cursorIndex(
      updated.map(({ key }) => key),
      chosen,
      undefined,
    );
    expect(updated[selected]?.item.title).toBe("chats");
    expect(updated[selected]?.index).toBe(3);
  });

  it("handles Backspace only on an empty submenu and keeps Tab inside the dialog", () => {
    const key = { key: "Backspace", defaultPrevented: false, isComposing: false };
    expect(paletteKey(key, "root", "")).toBeUndefined();
    expect(paletteKey(key, "theme", "filter")).toBeUndefined();
    expect(paletteKey(key, "theme", "")).toBe("back");
    expect(paletteKey({ ...key, key: "Tab" }, "root", "filter")).toBe("keep-focus");
  });

  it("does not execute or dismiss during text composition", () => {
    const key = { key: "Enter", defaultPrevented: false, isComposing: true };
    expect(paletteKey(key, "root", "input")).toBeUndefined();
    expect(paletteKey({ ...key, key: "Escape" }, "root", "input")).toBeUndefined();
    expect(paletteKey({ ...key, isComposing: false }, "root", "input")).toBe("execute");
    expect(
      paletteKey({ ...key, isComposing: false, defaultPrevented: true }, "root", "input"),
    ).toBeUndefined();
  });
});
