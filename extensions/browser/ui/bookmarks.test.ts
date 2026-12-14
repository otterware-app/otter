import { afterEach, expect, it, vi } from "vite-plus/test";
import { bookmarkUrl } from "./bookmarks";

afterEach(() => vi.unstubAllGlobals());

it("keeps a folder's bookmarks at the top level across restarts when the folder is removed", async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  vi.resetModules();
  const { saveBookmark, removeBookmark } = await import("./bookmarks");
  saveBookmark({ kind: "folder", id: "a", title: "Studio" });
  const page = {
    kind: "page",
    id: "b",
    title: "Style guide",
    url: "https://studio.example/",
  } as const;
  saveBookmark({ ...page, folderId: "a" });
  removeBookmark("a");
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
