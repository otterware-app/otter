import { create } from "zustand";
import { hostOf } from "@otter/client/web-address";

export type BookmarkFolder = { id: string; title: string; kind: "folder" };
export type Bookmark = {
  id: string;
  kind: "page";
  title: string;
  url: string;
  folderId?: string;
  favicon?: string;
};
export type BookmarkItem = BookmarkFolder | Bookmark;

const key = "otter:browser-bookmarks";

export function bookmarkUrl(input: string): string | null {
  const text = input.trim();
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(text);
  const explicit = /^https?:\/\//i.test(text);
  if (!explicit && !local && !/^[^\s/:]+\.[^\s/:]+(:\d+)?([/?#]|$)/.test(text)) return null;
  const url = URL.parse(explicit ? text : (local ? "http://" : "https://") + text);
  return url && !url.username && !url.password ? url.href : null;
}

function read(): BookmarkItem[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (!Array.isArray(saved)) return [];
    return saved.filter(
      (item) =>
        typeof item?.id === "string" &&
        typeof item.title === "string" &&
        (item.kind === "folder" ||
          (item.kind === "page" &&
            typeof item.url === "string" &&
            bookmarkUrl(item.url) === item.url)),
    );
  } catch {
    return [];
  }
}

export const useBookmarks = create<BookmarkItem[]>(read);

export function watchBookmarks() {
  const refresh = (event: StorageEvent) => {
    if (event.key === key || event.key === null) useBookmarks.setState(read(), true);
  };
  window.addEventListener("storage", refresh);
  useBookmarks.setState(read(), true);
  return () => window.removeEventListener("storage", refresh);
}

function edit(change: (items: BookmarkItem[]) => BookmarkItem[]) {
  return navigator.locks.request(key, async () => {
    const items = change(read());
    localStorage.setItem(key, JSON.stringify(items));
    useBookmarks.setState(items, true);
  });
}

export class BookmarkRemoved extends Error {}

export function saveBookmark(item: BookmarkItem, mode: "add" | "edit" = "add") {
  return edit((items) => {
    const folderId =
      item.kind === "page" && items.some((f) => f.kind === "folder" && f.id === item.folderId)
        ? item.folderId
        : undefined;
    const next =
      item.kind === "folder"
        ? item
        : { ...item, folderId, title: item.title.trim() || hostOf(item.url) };
    const index = items.findIndex((other) => other.id === item.id);
    if (mode === "edit" && index < 0) throw new BookmarkRemoved();
    return index < 0 ? [...items, next] : items.with(index, next);
  });
}

export function removeBookmark(id: string) {
  return edit((items) =>
    items
      .filter((item) => item.id !== id)
      .map((item) =>
        item.kind === "page" && item.folderId === id ? { ...item, folderId: undefined } : item,
      ),
  );
}
