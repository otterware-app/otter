import { chatSearchResults } from "@otter/client/agents/chat-list";
import type { Conversation } from "@otter/client/agents/chat-store";
import { findTokenRanges, messageTokens, type SearchRange } from "@otter/shared/chat-search";

export type ChatListMode =
  | { kind: "browse" }
  | { kind: "search"; query: string }
  | { kind: "select"; ids: ReadonlySet<string> };

export type ChatListItem =
  | { kind: "chat"; chat: Conversation }
  | { kind: "draft"; chat: Conversation }
  | { kind: "more"; count: number }
  | { kind: "section"; title: string }
  | {
      kind: "found";
      chat: Conversation;
      ranges: readonly SearchRange[];
      excerpt?: { text: string; ranges: SearchRange[]; turnId: string };
    };

export function listItemKey(item: ChatListItem) {
  switch (item.kind) {
    case "more":
      return item.kind;
    case "section":
      return item.kind + ":" + item.title;
    default:
      return item.kind + ":" + item.chat.id;
  }
}

export function shelfItems(
  shown: Conversation[],
  drafts: Conversation[],
  limit = shown.length,
): ChatListItem[] {
  return [
    ...drafts.map((chat) => ({ kind: "draft" as const, chat })),
    ...shown.slice(0, limit).map((chat) => ({ kind: "chat" as const, chat })),
    ...(shown.length > limit ? [{ kind: "more" as const, count: shown.length - limit }] : []),
  ];
}

export function visibleSelection(items: ChatListItem[], selected: ReadonlySet<string>) {
  return items.flatMap((item) =>
    item.kind === "chat" && selected.has(item.chat.id) ? [item.chat] : [],
  );
}

export function searchItems(
  chats: Conversation[],
  query: string,
  now: number,
  matches: Parameters<typeof chatSearchResults>[3],
): ChatListItem[] {
  const results = chatSearchResults(chats, query, now, matches);
  const titled = results.filter((r) => !r.match);
  const said = results.filter((r) => r.match);
  const tokens = messageTokens(query);
  return [
    ...(titled.length > 0 ? [{ kind: "section" as const, title: "Chats" }] : []),
    ...titled.map((r) => ({ kind: "found" as const, chat: r.chat, ranges: r.ranges })),
    ...(said.length > 0 ? [{ kind: "section" as const, title: "Messages" }] : []),
    ...said.map((r) => {
      const match = r.match!;
      const text = `${match.role === "user" ? "You" : "Agent"}: ${match.snippet}`;
      return {
        kind: "found" as const,
        chat: r.chat,
        ranges: r.ranges,
        excerpt: { text, ranges: findTokenRanges(text, tokens), turnId: match.turnId },
      };
    }),
  ];
}
