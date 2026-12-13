import type { Conversation } from "@otter/client/agents/chat-store";
import { describe, expect, it } from "vite-plus/test";

import { listItemKey, searchItems, shelfItems, visibleSelection } from "./chat-list-items.ts";

const now = Date.now();
function conversation(id: string, title: string): Conversation {
  return {
    id,
    title,
    provider: "test",
    sessionId: null,
    sessionOwned: false,
    lastResponseId: null,
    device: null,
    createdAt: now,
    updatedAt: now,
    tabs: [],
    turns: [],
    loaded: false,
  };
}

describe("Chats list", () => {
  it("keeps a chat named like a section or page button separate", () => {
    const draft = conversation("draft", "Unsent");
    const chats = [conversation("more", "Yesterday"), conversation("later", "Earlier")];
    const page = shelfItems(chats, [draft], 1);
    expect(page.map(listItemKey)).toEqual(["draft:draft", "chat:more", "more"]);
    expect(page.at(-1)).toEqual({ kind: "more", count: 1 });
    expect(shelfItems(chats, []).map(listItemKey)).toEqual(["chat:more", "chat:later"]);
  });

  it("does not apply a bulk action to a hidden conversation, draft or deleted chat", () => {
    const draft = conversation("draft", "Unsent");
    const chats = [conversation("one", "Yesterday"), conversation("two", "Earlier")];
    const selected = new Set(["one", "two", "draft", "deleted"]);
    expect(visibleSelection(shelfItems(chats, [draft], 1), selected)).toEqual([chats[0]]);
  });

  it("shows a title match once and lands a message match on the right turn", () => {
    const title = conversation("Chats", "Travel plans");
    const message = conversation("Messages", "Itinerary");
    const results = searchItems([title, message], "travel", now, [
      { id: title.id, turnId: "quoted", role: "assistant", snippet: "Travel" },
      { id: message.id, turnId: "target", role: "user", snippet: "When to travel?" },
      { id: "gone", turnId: "absent", role: "assistant", snippet: "Travel" },
    ]);
    expect(results.map(listItemKey)).toEqual([
      "section:Chats",
      "found:Chats",
      "section:Messages",
      "found:Messages",
    ]);
    expect(results.at(-1)).toMatchObject({
      excerpt: { text: "You: When to travel?", turnId: "target", ranges: [{ start: 13, end: 19 }] },
    });
  });
});
