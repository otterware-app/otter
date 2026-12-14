import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { emptyChats, newConversation } from "@otter/extension-agents/client/chat-state";
import {
  chatPageId,
  ensureChatPage,
  giveBack,
  newTab,
  useBrowser,
} from "@otter/extension-browser/ui/store";
import { cleanChatPages } from "./chat-pages";

const owner = { id: "copy", userId: "one", legacy: false };
const now = Date.now();
const chat = { ...newConversation(), id: "shared", returnedAt: now };
const ready = { ...emptyChats(), owner, ready: true, conversations: [chat] };
const settled = { ...ready, conversations: [{ ...chat, settledAt: now }] };
const chatPages = () => useBrowser.getState().tabs.map((tab) => tab.chatId);
const day = 86_400_000;

beforeEach(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  useBrowser.setState({ tabs: [], activeId: null });
  newTab();
  ensureChatPage("shared", "tab", "", "");
});
afterEach(() => vi.unstubAllGlobals());

it("waits for the chat list before dropping orphaned pages and follows deletions", () => {
  const loading = { ...emptyChats(), owner };
  ensureChatPage("missing", "tab", "", "");
  cleanChatPages(loading, emptyChats(), now, 7);
  expect(chatPages()).toEqual([undefined, "shared", "missing"]);
  cleanChatPages(ready, loading, now, 7);
  expect(chatPages()).toEqual([undefined, "shared"]);
  cleanChatPages({ ...ready, conversations: [] }, ready, now, 7);
  expect(chatPages()).toEqual([undefined]);
});

it("drops pages on expiry even when the same copy reconnects", () => {
  cleanChatPages(emptyChats(), ready, now, 7);
  cleanChatPages({ ...ready, owner: { ...owner } }, emptyChats(), now, 7);
  expect(chatPages()).toEqual([undefined]);
});

it("clears every old chat page on a switch, including restored or reused IDs", () => {
  ensureChatPage("unloaded", "tab", "", "");
  cleanChatPages({ ...ready, owner: { ...owner, id: "other", userId: "two" } }, ready, now, 7);
  expect(chatPages()).toEqual([undefined]);
});

it("closes every page of a settled chat except ones the user took back", () => {
  ensureChatPage("shared", "second", "", "");
  ensureChatPage("shared", "third", "", "");
  giveBack(chatPageId("shared", "second"));
  cleanChatPages(settled, ready, now, null);
  expect(chatPages()).toEqual([undefined, undefined]);
});

it("applies the same quiet period as the chat list, including off and pinned chats", () => {
  const later = now + 8 * day;
  cleanChatPages(ready, ready, later, null);
  cleanChatPages(ready, ready, later, 10);
  cleanChatPages({ ...ready, conversations: [{ ...chat, pinnedAt: now }] }, ready, later, 7);
  expect(chatPages()).toEqual([undefined, "shared"]);
  cleanChatPages(ready, ready, later, 7);
  expect(chatPages()).toEqual([undefined]);
});

it("waits for ongoing work and a viewed chat to be released", () => {
  const runs = { shared: { requestId: "request", convoId: "shared", provider: "agent" } };
  cleanChatPages({ ...settled, runs }, ready, now, 7);
  const watched = { ...settled, watched: "shared" };
  cleanChatPages(watched, settled, now, 7);
  expect(chatPages()).toEqual([undefined, "shared"]);
  cleanChatPages(settled, watched, now, 7);
  expect(chatPages()).toEqual([undefined]);
});

it("keeps the visible Browser page until the user switches away after auto-settle", () => {
  ensureChatPage("shared", "other", "", "");
  const later = now + 8 * day;
  const visible = chatPageId("shared", "tab");
  cleanChatPages(ready, ready, later, 7, (id) => id === visible);
  expect(
    useBrowser
      .getState()
      .tabs.filter((t) => t.chatId)
      .map((t) => t.id),
  ).toEqual([visible]);
  cleanChatPages(ready, ready, later, 7);
  expect(chatPages()).toEqual([undefined]);
});
