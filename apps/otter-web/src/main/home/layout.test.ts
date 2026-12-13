import { describe, expect, it } from "vite-plus/test";
import { mailLayoutFor, panelRoom, mailPaneLayout } from "./layout";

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

describe("mail pane visibility", () => {
  const inbox = {
    fullInbox: true,
    hasList: true,
    reading: false,
    settings: false,
    composing: false,
  };

  it("keeps the same list in Full inbox while switching to the reader and back", () => {
    expect(mailPaneLayout(inbox)).toEqual({
      listMounted: true,
      listVisible: true,
      showMain: false,
      joined: false,
    });
    expect(mailPaneLayout({ ...inbox, reading: true })).toEqual({
      listMounted: true,
      listVisible: false,
      showMain: true,
      joined: false,
    });
  });

  it("keeps the list during composition but unmounts it for Settings and other modules", () => {
    expect(mailPaneLayout({ ...inbox, fullInbox: false, composing: true })).toEqual({
      listMounted: true,
      listVisible: false,
      showMain: true,
      joined: false,
    });
    for (const change of [{ settings: true }, { hasList: false }])
      expect(mailPaneLayout({ ...inbox, ...change })).toEqual({
        listMounted: false,
        listVisible: false,
        showMain: true,
        joined: false,
      });
  });

  it("only joins a visible list to a visible reader", () => {
    expect(mailPaneLayout({ ...inbox, fullInbox: false })).toEqual({
      listMounted: true,
      listVisible: true,
      showMain: true,
      joined: true,
    });
  });
});
