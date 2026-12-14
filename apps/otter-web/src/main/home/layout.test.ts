import { describe, expect, it } from "vite-plus/test";
import {
  browserSplitWidth,
  canSplitBrowser,
  mailLayoutFor,
  panelRoom,
  mailPaneLayout,
} from "./layout";

describe("mail pane layout", () => {
  const left = { sidebar: 240, list: 380 };
  it("divides the workspace between the reader and page independently of the right panel", () => {
    expect(browserSplitWidth(1600, { sidebar: 240 })).toBe(652);
    expect(browserSplitWidth(1600, { sidebar: 240, agent: 360 })).toBe(472);
    expect(browserSplitWidth(1600, { sidebar: 240, calendar: 260 })).toBe(522);
    expect(browserSplitWidth(1600, left)).toBe(462);
    expect(browserSplitWidth(2560, left)).toBe(720);
  });
  it("uses tabs when the sidebar and panel leave too little room for a page beside the reader", () => {
    const sides = { sidebar: 240, agent: 360 };
    expect(canSplitBrowser(1120, { sidebar: 240 })).toBe(false);
    expect(canSplitBrowser(1440, { sidebar: 240 })).toBe(true);
    expect(canSplitBrowser(1440, sides)).toBe(false);
    expect(canSplitBrowser(1600, sides)).toBe(true);
    expect(canSplitBrowser(1600, { ...sides, list: 380 })).toBe(false);
    expect(mailLayoutFor("split", 1120, { ...sides, list: 380 })).toBe("full");
  });
  it("keeps a readable split until an open panel takes the last pixel of space", () => {
    expect(mailLayoutFor("auto", 1236, left)).toBe("split");
    expect(mailLayoutFor("auto", 1235, left)).toBe("full");
    expect(mailLayoutFor("auto", 1600, { ...left, browser: 364 })).toBe("split");
    expect(mailLayoutFor("auto", 1600, { ...left, browser: 364, agent: 360 })).toBe("full");
  });
  it("honors the explicit layout and reserves only visible widths for the reader", () => {
    expect(mailLayoutFor("full", 2000, left)).toBe("full");
    expect(mailLayoutFor("split", 1024, left)).toBe("split");
    expect(panelRoom(1600, left)).toBe(564);
    expect(panelRoom(1600, { sidebar: 240 })).toBe(944);
    expect(panelRoom(1600, { agent: 360 })).toBe(824);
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
