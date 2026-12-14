import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { bookmarkUrl } from "./bookmarks";

afterEach(() => vi.unstubAllGlobals());

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  vi.resetModules();
});

it("preserves another window's changes when both edit their own copy of the list", async () => {
  const first = await import("./bookmarks");
  vi.resetModules();
  const second = await import("./bookmarks");
  const a = { kind: "folder", id: "a", title: "Studio" } as const;
  const b = { kind: "folder", id: "b", title: "Reading" } as const;
  await first.saveBookmark(a);
  await second.saveBookmark(b);
  expect(second.useBookmarks.getState()).toEqual([a, b]);
  await first.removeBookmark(a.id);
  await expect(second.saveBookmark({ ...a, title: "Work" }, "edit")).rejects.toThrow(
    second.BookmarkRemoved,
  );
  expect(first.useBookmarks.getState()).toEqual([b]);
});

it("keeps a folder's bookmarks at the top level across restarts when the folder is removed", async () => {
  const { saveBookmark, removeBookmark } = await import("./bookmarks");
  await saveBookmark({ kind: "folder", id: "a", title: "Studio" });
  const page = {
    kind: "page",
    id: "b",
    title: "Style guide",
    url: "https://studio.example/",
  } as const;
  await saveBookmark({ ...page, folderId: "a" });
  await removeBookmark("a");
  vi.resetModules();
  const { useBookmarks } = await import("./bookmarks");
  expect(useBookmarks.getState()).toEqual([page]);
});

it("accepts web addresses without turning searches or scripts into bookmarks", () => {
  expect(bookmarkUrl("studio.example/guide")).toBe("https://studio.example/guide");
  expect(bookmarkUrl("localhost:7752")).toBe("http://localhost:7752/");
  expect(bookmarkUrl("studio guide")).toBeNull();
  expect(bookmarkUrl("javascript:alert(1)")).toBeNull();
  expect(bookmarkUrl("https://user:password@studio.example/")).toBeNull();
});
