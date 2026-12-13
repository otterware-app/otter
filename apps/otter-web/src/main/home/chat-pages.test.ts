import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { ensureChatPage, newTab, useBrowser } from "@otter/extension-browser/ui/store";
import { closeRemovedChatPages } from "./chat-pages";

const owner = { id: "copy", userId: "one", legacy: false };
const conversations = [{ id: "shared" }];
const chatPages = () => useBrowser.getState().tabs.map((tab) => tab.chatId);

beforeEach(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
  useBrowser.setState({ tabs: [], activeId: null });
  newTab();
  ensureChatPage("shared", "tab", "", "");
});
afterEach(() => vi.unstubAllGlobals());

it("keeps restored pages across first hydration, then closes a removed chat's pages", () => {
  closeRemovedChatPages({ owner, conversations: [] }, { owner: null, conversations: [] });
  closeRemovedChatPages({ owner, conversations }, { owner, conversations: [] });
  expect(chatPages()).toEqual([undefined, "shared"]);
  closeRemovedChatPages({ owner, conversations: [] }, { owner, conversations });
  expect(chatPages()).toEqual([undefined]);
});

it("drops pages on expiry even when the same copy reconnects", () => {
  closeRemovedChatPages({ owner: null, conversations: [] }, { owner, conversations });
  closeRemovedChatPages({ owner: { ...owner }, conversations }, { owner: null, conversations: [] });
  expect(chatPages()).toEqual([undefined]);
});

it("clears every old chat page on a switch, including restored or reused IDs", () => {
  ensureChatPage("unloaded", "tab", "", "");
  closeRemovedChatPages(
    { owner: { id: "other", userId: "two", legacy: false }, conversations },
    { owner, conversations },
  );
  expect(chatPages()).toEqual([undefined]);
});
