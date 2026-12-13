import { describe, expect, it } from "vite-plus/test";
import { shelveChats } from "@otter/client/agents/chat-shelves";
import type { Conversation } from "@otter/client/agents/chat-store";
import { previewDrop, sameItems, shelfItems, type ChatShelves } from "./shelf-items";

function chat(id: string, fields: Partial<Conversation> = {}): Conversation {
  return {
    id,
    title: id,
    provider: "agent",
    sessionId: null,
    sessionOwned: true,
    lastResponseId: null,
    device: null,
    createdAt: 0,
    updatedAt: 0,
    tabs: [],
    turns: [{ id: "question", role: "user", text: "hello" }],
    loaded: true,
    ...fields,
  };
}

const empty: ChatShelves = { pinned: [], active: [], snoozed: [], settled: [] };
const ids = ({ items }: ReturnType<typeof shelfItems>) =>
  items.flatMap((item) => (item.kind === "chat" ? [item.id] : []));

describe("the ordered sidebar", () => {
  it("keeps a selected settled chat visible beyond the current page without duplicating it", () => {
    const shelves = { ...empty, settled: ["a", "b", "c", "d"].map((id) => chat(id)) };
    const first = shelfItems(shelves, "d", false, true, 2);
    expect(ids(first)).toEqual(["a", "b", "d"]);
    expect(first).toMatchObject({ hiddenSettled: 1, visibleSettled: 3 });
    const next = shelfItems(shelves, "d", false, true, 4);
    expect(ids(next)).toEqual(["a", "b", "c", "d"]);
    expect(next).toMatchObject({ hiddenSettled: 0, visibleSettled: 4 });
  });

  it("only exposes expanded rows to sweeping and dragging", () => {
    const shelves = {
      pinned: [chat("pin")],
      active: [chat("active")],
      snoozed: [chat("wake")],
      settled: [chat("done")],
    };
    const collapsed = shelfItems(shelves, "done", false, false, 10);
    expect(ids(collapsed)).toEqual(["pin", "active"]);
    expect(collapsed.hiddenSettled).toBe(0);
    expect(ids(shelfItems(shelves, "done", true, false, 10))).toEqual(["pin", "active", "wake"]);
    expect(ids(shelfItems(shelves, "done", true, true, 10))).toEqual([
      "pin",
      "active",
      "wake",
      "done",
    ]);
    expect(shelfItems(empty, "", false, false, 10).items).toEqual([]);
  });

  it("distinguishes moves and reorders from updates to titles during a drag", () => {
    const items = (fields: Partial<ChatShelves>) =>
      shelfItems({ ...empty, ...fields }, "", false, false, 10).items;
    const before = items({ active: [chat("a"), chat("b")] });
    expect(sameItems(before, items({ active: [chat("a", { title: "renamed" }), chat("b")] }))).toBe(
      true,
    );
    expect(sameItems(before, items({ active: [chat("b"), chat("a")] }))).toBe(false);
    expect(sameItems(before, items({ pinned: [chat("a")], active: [chat("b")] }))).toBe(false);
    expect(sameItems(before, items({ active: [chat("a")] }))).toBe(false);
  });

  it("previews all pin positions without mutating the store and restores them on release", () => {
    const original = [chat("a", { pinnedAt: 1 }), chat("b", { settledAt: 10 }), chat("c")];
    const projected = previewDrop(original, {
      id: "b",
      shelf: "pinned",
      at: 20,
      pinnedAt: new Map([
        ["a", 30],
        ["b", 20],
      ]),
    });
    const shelves = shelveChats(projected, {
      working: new Set(),
      needsYou: new Set(),
      now: 20,
      autoSettleDays: null,
    });
    expect(shelves.pinned.map((row) => row.id)).toEqual(["b", "a"]);
    expect(projected[2]).toBe(original[2]);
    expect(original[0]?.pinnedAt).toBe(1);
    expect(original[1]?.settledAt).toBe(10);
    expect(previewDrop(original, null)).toBe(original);
  });
});
