import { describe, expect, it } from "vite-plus/test";

import { uniqueListRows } from "./list-keys.ts";

describe("uniqueListRows", () => {
  it("keeps a conversation that two pages both returned once, from the first page", () => {
    const first = { accountId: "a", threadId: "t1", id: "m3" };
    const pages = [
      [{ accountId: "a", threadId: "t0", id: "m0" }, first],
      [
        { accountId: "a", threadId: "t1", id: "m3" },
        { accountId: "a", threadId: "t2", id: "m4" },
      ],
    ];
    expect(uniqueListRows(pages.flat()).map((row) => row.id)).toEqual(["m0", "m3", "m4"]);
    expect(uniqueListRows(pages.flat())[1]).toBe(first);
  });

  it("keeps sibling drafts distinct across overlapping pages and a conversation row", () => {
    const first = { accountId: "a", threadId: "t", id: "1", labelIds: ["DRAFT"] };
    const second = { ...first, id: "2" };
    const inbox = { ...first, threadCount: 3 };
    expect(uniqueListRows([first, second, second, inbox, first])).toEqual([first, second, inbox]);
  });

  it("tells the same thread id in two mailboxes apart", () => {
    const rows = [
      { accountId: "a", threadId: "t1", id: "m1" },
      { accountId: "b", threadId: "t1", id: "m1" },
    ];
    expect(uniqueListRows(rows)).toHaveLength(2);
  });
});
