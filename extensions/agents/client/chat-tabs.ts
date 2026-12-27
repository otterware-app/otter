import { chatTabId, type ChatTab, type ChatTabRef } from "@otter/contracts/chats";
import { type ChatChange } from "./api.ts";
import { isChatFileLink } from "./chat-links.ts";
import { set, clampTitle, patchConversation } from "./chat-state.ts";

/** A tab open in the chat's panel; a closed one is still in the chat's context. */
export const isOpenTab = (tab: ChatTab) => !tab.closedAt;

/**
 * Opens a tab in the chat's panel, or brings back one closed there. `show: false` leaves a tab
 * you closed closed, and the panel on the tab it shows.
 */
export function openChatTab(
  convoId: string,
  ref: ChatTabRef,
  title: string,
  {
    show = true,
    made,
    closed = false,
    id = chatTabId(ref),
  }: {
    show?: boolean;
    made?: boolean;
    /** Only kept in the chat's details, unopened: it opens when you click it. */
    closed?: boolean;
    /** A tab of its own, not the one showing `ref`. */
    id?: string;
  } = {},
): void {
  set((s) => {
    const convo = s.conversations.find((c) => c.id === convoId);
    if (!convo) return s;
    const existing = convo.tabs.find((t) => t.id === id);
    if (existing?.closedAt && !show) return s;
    const now = Date.now();
    const tabs = existing
      ? (existing.closedAt && !closed) || (made && !existing.made)
        ? convo.tabs.map((t) =>
            t === existing
              ? { ...t, ...(!closed && { closedAt: null }), ...(made && { made: true }) }
              : t,
          )
        : convo.tabs
      : [
          ...convo.tabs,
          {
            id,
            title: clampTitle(title),
            ref,
            addedAt: now,
            ...(made && { made: true }),
            ...(closed && { closedAt: now }),
          },
        ];
    const conversations =
      tabs === convo.tabs
        ? s.conversations
        : s.conversations.map((c) => (c === convo ? { ...c, tabs, updatedAt: now } : c));
    const activeTabs =
      !closed && (show || !s.activeTabs[convoId])
        ? { ...s.activeTabs, [convoId]: id }
        : s.activeTabs;
    return { conversations, activeTabs };
  });
}

/**
 * Files a page the Browser already has open. The chat's own date stays, so a newer copy of it
 * elsewhere still replaces this one.
 */
export function fileChatPage(convoId: string, id: string, url: string, title: string): void {
  patchConversation(convoId, (c) => ({
    ...c,
    tabs: [
      ...c.tabs,
      { id, title: clampTitle(title), ref: { kind: "page", url }, addedAt: Date.now() },
    ],
  }));
}

export function showChatTab(convoId: string, tabId: string): void {
  set((s) => ({ activeTabs: { ...s.activeTabs, [convoId]: tabId } }));
}

export function closeChatTab(convoId: string, tabId: string): void {
  set((s) => {
    const convo = s.conversations.find((c) => c.id === convoId);
    const open = convo?.tabs.filter(isOpenTab) ?? [];
    const at = open.findIndex((t) => t.id === tabId);
    if (!convo || at < 0) return s;
    const rest = open.filter((t) => t.id !== tabId);
    const shown = s.activeTabs[convoId];
    const activeTabs = { ...s.activeTabs };
    if (shown === tabId || !shown) {
      const next = rest[at - 1] ?? rest[at];
      if (next) activeTabs[convoId] = next.id;
      else delete activeTabs[convoId];
    }
    const tabs = convo.tabs.map((t) => (t.id === tabId ? { ...t, closedAt: Date.now() } : t));
    return {
      conversations: s.conversations.map((c) =>
        c === convo ? { ...c, tabs, updatedAt: Date.now() } : c,
      ),
      activeTabs,
    };
  });
}

export function reorderChatTabs(convoId: string, order: string[]): void {
  patchConversation(convoId, (c) => ({
    ...c,
    tabs: [
      ...order.flatMap((id) => c.tabs.filter((t) => t.id === id)),
      ...c.tabs.filter((t) => !order.includes(t.id)),
    ],
    updatedAt: Date.now(),
  }));
}

export const hostOf = (url: string) => URL.parse(url)?.host.replace(/^www\./, "") ?? url;

export const basename = (path: string) => path.split(/[\\/]/).pop() || path;

export function changeTab(
  change: ChatChange,
): { ref: ChatTabRef; title: string; made: boolean } | null {
  const { target } = change;
  if (target.kind === "thread" || target.kind === "draft")
    return {
      ref: { kind: target.kind, accountId: target.accountId, id: target.id },
      title: change.title,
      made: target.kind === "draft",
    };
  if (target.kind === "event" && target.url && change.action !== "deleted")
    return { ref: { kind: "page", url: target.url }, title: change.title, made: true };
  return null;
}

export function linkedFiles(text: string): { title: string; href: string }[] {
  return [...text.matchAll(/\[([^\]]*)\]\(<?([^)\s>]+)>?\)/g)].flatMap(([, label, href]) =>
    isChatFileLink(href) && !href.startsWith("data:")
      ? [{ title: label.trim() || basename(href), href }]
      : [],
  );
}
