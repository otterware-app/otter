import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import type { BrowserTab } from "./store";

import { readableItems } from "@otter/shared/schema";
const readTabs = S.decodeUnknownSync(
  S.fromJsonString(
    S.Struct({
      activeId: S.optional(S.Unknown),
      tabs: readableItems(
        S.StructWithRest(S.Struct({ id: S.String, url: S.String }), [
          S.Record(recordKey, S.Unknown),
        ]),
      ),
    }),
  ),
);
type Tabs = { tabs: BrowserTab[]; activeId: string | null };

const keys = {
  tabs: "gmail:browser-tabs",
  links: "gmail:browser-open-links",
  pinned: "gmail:browser-pinned",
  extensionsButton: "gmail:browser-extensions-button",
};

function read(key: keyof typeof keys) {
  try {
    return localStorage.getItem(keys[key]);
  } catch {
    return null;
  }
}

export function storePreference(key: keyof typeof keys, value: string): boolean {
  try {
    localStorage.setItem(keys[key], value);
    return true;
  } catch {
    // Even when storage is full, the page must still change owners and close.
    return false;
  }
}

function savedPinned(): string[] {
  try {
    const pinned: unknown = JSON.parse(read("pinned") ?? "[]");
    return Array.isArray(pinned) ? pinned.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function savedTabs(): Tabs {
  try {
    const saved = readTabs(read("tabs") ?? "");
    const tabs = saved.tabs.map((tab) => {
      const chatId = typeof tab.chatId === "string" ? tab.chatId : undefined;
      const pinned = !chatId && tab.pinned === true;
      const pinnedUrl = pinned
        ? typeof tab.pinnedUrl === "string" && tab.pinnedUrl
          ? tab.pinnedUrl
          : tab.url || undefined
        : undefined;
      return {
        id: tab.id,
        url: tab.url,
        title: typeof tab.title === "string" ? tab.title : "",
        favicon: typeof tab.favicon === "string" ? tab.favicon : null,
        loading: false,
        ...(chatId ? { chatId } : {}),
        ...(typeof tab.chatTabId === "string" ? { chatTabId: tab.chatTabId } : {}),
        ...(pinned ? { pinned: true } : {}),
        ...(pinnedUrl ? { pinnedUrl } : {}),
      };
    });
    const activeId = tabs.find((tab) => tab.id === saved.activeId)?.id ?? null;
    return { tabs, activeId };
  } catch {
    return { tabs: [], activeId: null };
  }
}

export function restoreTabs() {
  return {
    ...savedTabs(),
    openLinksIn: read("links") === "browser" ? ("browser" as const) : ("app" as const),
    pinned: savedPinned(),
    extensionsButton: read("extensionsButton") !== "0",
  };
}

let lastPersistedTabs = "";
export function persistTabs(state: Tabs) {
  const tabs = state.tabs.map(
    ({ id, url, title, favicon, chatId, chatTabId, pinned, pinnedUrl }) => ({
      id,
      url,
      title,
      favicon,
      chatId,
      chatTabId,
      ...(pinned ? { pinned: true } : {}),
      ...(pinned && pinnedUrl ? { pinnedUrl } : {}),
    }),
  );
  const serialized = JSON.stringify({ tabs, activeId: state.activeId });
  if (serialized === lastPersistedTabs) return;
  if (storePreference("tabs", serialized)) lastPersistedTabs = serialized;
}
