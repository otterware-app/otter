import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  forgetSearch,
  labelSearchToken,
  recentSearches,
  rememberSearch,
  setOperator,
  toggleToken,
} from "./gmail-query.ts";

it("preserves excluded and quoted text when replacing identical filters", () => {
  expect(setOperator('-from:alex subject:"from:alex" from:alex', "from", "New Contact")).toBe(
    '-from:alex subject:"from:alex" from:"New Contact"',
  );
  expect(toggleToken("-is:unread is:unread is:UNREAD", "is:unread")).toBe("-is:unread");
});

it("searches a label by its name, even one named after a built-in property", () => {
  expect(labelSearchToken("INBOX", null)).toBe("in:inbox");
  expect(labelSearchToken("constructor", "constructor")).toBe("label:constructor");
});

const storage = new Map<string, string>();
vi.mock("@otter/client/host", () => ({ host: () => ({ storage }) }));
beforeEach(() => storage.clear());

describe("Recent mail searches", () => {
  it("keeps users, standalone mail, and unidentified searches separate", () => {
    storage.set("search:recent", JSON.stringify(["legacy"]));
    rememberSearch("alice", "a");
    rememberSearch("bob", "b");
    rememberSearch("local", null);
    rememberSearch("pending", undefined);
    expect(recentSearches("a")).toEqual(["alice"]);
    expect(recentSearches("b")).toEqual(["bob"]);
    expect(recentSearches(null)).toEqual(["local"]);
    expect(recentSearches(undefined)).toEqual([]);
    expect(recentSearches("null")).toEqual([]);
    forgetSearch("alice", "b");
    expect(recentSearches("a")).toEqual(["alice"]);
    forgetSearch("alice", "a");
    expect(recentSearches("a")).toEqual([]);
  });

  it("remembers up to eight distinct searches, most recent first", () => {
    for (let i = 0; i < 10; i++) rememberSearch(String(i), "a");
    rememberSearch(" 7 ", "a");
    rememberSearch("  ", "a");
    expect(recentSearches("a")).toEqual(["7", "9", "8", "6", "5", "4", "3", "2"]);
  });

  it("leaves searching available when local storage is corrupt or full", () => {
    rememberSearch("ok", "a");
    const key = [...storage.keys()][0]!;
    storage.set(key, "!");
    expect(recentSearches("a")).toEqual([]);
    storage.set(key, JSON.stringify([null, 3, "good", ""]));
    expect(recentSearches("a")).toEqual(["good"]);
    const set = vi.spyOn(storage, "set").mockImplementation(() => {
      throw new Error("quota");
    });
    try {
      expect(() => rememberSearch("hello", "a")).not.toThrow();
      expect(() => forgetSearch("good", "a")).not.toThrow();
    } finally {
      set.mockRestore();
    }
  });
});
