import { describe, expect, it } from "vite-plus/test";
import { mailLayoutFor, panelRoom } from "./layout";

describe("mail pane layout", () => {
  const left = { sidebar: 240, list: 380 };
  it("keeps a readable split until an open panel takes the last pixel of space", () => {
    expect(mailLayoutFor("auto", 1236, left)).toBe("split");
    expect(mailLayoutFor("auto", 1235, left)).toBe("full");
    expect(mailLayoutFor("auto", 1600, { ...left, browser: 364 })).toBe("split");
    expect(mailLayoutFor("auto", 1600, { ...left, browser: 364, calendar: 260 })).toBe("full");
  });
  it("honors the explicit layout and reserves only visible widths for the reader", () => {
    expect(mailLayoutFor("full", 2000, left)).toBe("full");
    expect(mailLayoutFor("split", 1024, left)).toBe("split");
    expect(panelRoom(1600, left)).toBe(564);
    expect(panelRoom(1600, { sidebar: 240 })).toBe(944);
    expect(panelRoom(1600, { calendar: 260 })).toBe(924);
  });
});
