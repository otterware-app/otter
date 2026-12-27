import { expect, it } from "vite-plus/test";
import type { ChatTab } from "@otter/contracts/chats";
import type { ChatProvider } from "./agent-providers.ts";
import { chatDetails } from "./chat-details.ts";
import { newConversation } from "./chat-state.ts";

const page = (id: string, url: string): ChatTab => ({
  id,
  title: id,
  ref: { kind: "page", url },
  addedAt: 1,
});

it("lists the pages a chat used as sources, never an untouched new tab", () => {
  const tabs = [page("settings", "https://example.test/settings"), page("New tab", "")];
  const { sources, outputs } = chatDetails({ ...newConversation(), tabs }, {
    name: "Agent",
  } as ChatProvider);
  expect(sources.map((tab) => tab.id)).toEqual(["settings"]);
  expect(outputs).toEqual([]);
});
