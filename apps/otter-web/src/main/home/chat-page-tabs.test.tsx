// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { closeChatTab, useChats } from "@otter/extension-agents/client/chat-store";
import { emptyChats, newConversation } from "@otter/extension-agents/client/chat-state";
import {
  chatPageId,
  closeChatPage,
  newTab,
  routeLinks,
  selectTab,
  updateTab,
  useBrowser,
  useBrowserEvents,
} from "@otter/extension-browser/ui/store";
import { startBrowserUI } from "../browser-host";
import { ChatPages } from "./chat-pages";

const listeners = vi.hoisted(() => {
  Object.assign(window, { desktopBridge: { platform: "linux", features: {}, on: () => () => {} } });
  return new Map<string, (params: unknown) => void>();
});
vi.mock("@otter/extension-browser/ui/bridge", () => ({
  browserCall: async () => {},
  onBrowser: (name: string, listener: (params: unknown) => void) => {
    listeners.set(name, listener);
    return () => listeners.delete(name);
  },
}));
vi.mock("../features", () => ({ features: { browser: true } }));
vi.mock("@otter/extension-agents/client/auto-settle", () => ({ useAutoSettleDays: () => null }));

const owner = { id: "copy", userId: "one", legacy: false };
const now = Date.now();
const listed = (id: string) => ({
  ...newConversation(),
  id,
  loaded: false,
  updatedAt: 1000,
  returnedAt: now,
});
const chat = (id = "chat") => useChats.getState().conversations.find((c) => c.id === id)!;
const pages = () => useBrowser.getState().tabs;
const page = (id: string, url: string, chatId = "chat") => ({
  id: chatPageId(chatId, id),
  chatId,
  chatTabId: id,
  url,
  title: id,
  favicon: null,
  loading: false,
  keep: true,
});

function App() {
  useBrowserEvents();
  return <ChatPages />;
}

beforeEach(() => {
  startBrowserUI();
  useChats.setState({
    ...emptyChats(),
    owner,
    ready: true,
    conversations: [listed("chat"), listed("other")],
  });
  render(<App />);
  act(() => {
    useBrowser.setState({
      activeId: null,
      tabs: [
        page("sign-in", "https://example.test/sign-in"),
        page("settings", "https://example.test/settings"),
        page("theirs", "https://example.test/other", "other"),
      ],
    });
  });
});
afterEach(() => {
  cleanup();
  routeLinks(null);
  useBrowser.setState(useBrowser.getInitialState());
  useChats.setState(emptyChats());
});

/** What loading a chat does with what core has of it. */
const loadFromCore = () =>
  act(() => {
    useChats.setState((s) => ({
      conversations: s.conversations.map((c) => ({ ...c, tabs: [], loaded: true })),
    }));
  });

it("keeps every live page in its own chat when the stored chat replaces its tabs", () => {
  useChats.setState({ activeTabs: { chat: "sign-in" } });
  loadFromCore();
  expect(chat().tabs.map((t) => t.id)).toEqual(["sign-in", "settings"]);
  expect(chat().tabs.every((t) => !t.closedAt)).toBe(true);
  expect(chat("other").tabs.map((t) => t.id)).toEqual(["theirs"]);
  expect(useChats.getState().activeTabs).toEqual({ chat: "sign-in" });
  expect(chat().updatedAt).toBe(1000);
});

it("files pages restored before the chat list, once it's there", () => {
  act(() => {
    useChats.setState({ ready: false, conversations: [listed("chat"), listed("other")] });
  });
  expect(chat().tabs).toEqual([]);
  act(() => useChats.setState({ ready: true }));
  expect(chat().tabs).toHaveLength(2);
});

it("files a page once however it redirects", () => {
  act(() => updateTab(chatPageId("chat", "sign-in"), { url: "https://example.test/home" }));
  loadFromCore();
  expect(chat().tabs.map((t) => t.id)).toEqual(["sign-in", "settings"]);
});

it("never brings back a closed page, and closes one closed on another device", () => {
  act(() => closeChatTab("chat", "sign-in"));
  expect(pages().map((t) => t.chatTabId)).toEqual(["settings", "theirs"]);
  expect(chat().tabs.find((t) => t.id === "sign-in")?.closedAt).toBeTruthy();
  act(() => {
    closeChatPage("chat", "settings");
    closeChatTab("chat", "settings");
  });
  act(() => closeChatTab("other", "theirs"));
  expect(pages()).toEqual([]);
});

it("shows the page picked in Browser in its chat, leaving the other chat's alone", () => {
  act(() => selectTab(chatPageId("other", "theirs")));
  act(() => selectTab(chatPageId("chat", "sign-in")));
  act(() => selectTab(null));
  expect(useChats.getState().activeTabs).toEqual({ chat: "sign-in", other: "theirs" });
});

const linkedUrl = "https://example.test/linked";
const openFrom = (from: number, background = false) =>
  act(() => listeners.get("browser:openTab")!({ url: linkedUrl, background, from }));
const linked = () => pages().filter((t) => t.url === linkedUrl);

it("keeps what a chat's page opens in that chat, whichever chat is shown", () => {
  const shownChat = vi.fn();
  routeLinks(shownChat);
  updateTab(chatPageId("chat", "sign-in"), { pageId: 7 });
  const mine = newTab();
  openFrom(7);
  expect(shownChat).not.toHaveBeenCalled();
  expect(linked()).toMatchObject([{ chatId: "chat", keep: true }]);
  expect(chat().tabs.at(-1)?.id).toBe(linked()[0]?.chatTabId);
  expect(chat("other").tabs.map((t) => t.id)).toEqual(["theirs"]);
  expect(useBrowser.getState().activeId).toBe(mine);
});

it("follows a link from the page shown, unless it opens in the background", () => {
  const opener = chatPageId("chat", "sign-in");
  act(() => {
    updateTab(opener, { pageId: 7 });
    selectTab(opener);
  });
  openFrom(7, true);
  expect(useBrowser.getState().activeId).toBe(opener);
  expect(useChats.getState().activeTabs.chat).toBe("sign-in");
  openFrom(7);
  expect(useBrowser.getState().activeId).toBe(linked()[1]?.id);
  expect(useChats.getState().activeTabs.chat).toBe(linked()[1]?.chatTabId);
});

it("keeps a link from one of the user's pages out of every chat", () => {
  updateTab(newTab(), { pageId: 8 });
  openFrom(8);
  expect(linked()).toHaveLength(1);
  expect(linked()[0]?.chatId).toBeUndefined();
});
