import { useRef, useState, type KeyboardEvent } from "react";
import { SearchIcon, XIcon } from "lucide-react";
import {
  findTokenRanges,
  messageTokens,
  splitSearchText,
  type SearchRange,
} from "@otter/shared/chat-search";
import { AgentAvatar } from "../agent-providers";
import {
  chatSearchResults,
  messageSearchQuery,
  useChatMessageSearch,
  type ChatSearchResult,
} from "@otter/client/agents/chat-list";
import { showFoundMessage, type Conversation } from "@otter/client/agents/chat-store";
import { chatLastMessageAt, shortAgo } from "@otter/client/agents/chat-shelves";
import { cn } from "@otter/ui/lib/utils";
import { openClawAgentId } from "@otter/client/agents/agent-providers";
import type { AgentName } from "./use-sidebar-chats";

const resultId = (index: number) => `agent-search-result-${index}`;
const scrollIntoView = (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest" });

export function useChatSearch(shown: Conversation[], now: number, onSelect: (id: string) => void) {
  const [query, setQuery] = useState("");
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const searching = query.trim().length > 0;
  const messageQuery = messageSearchQuery(query);
  const messageSearch = useChatMessageSearch(query);
  const results = chatSearchResults(shown, query, now, messageSearch.data);
  const active = Math.max(
    0,
    results.findIndex((r) => r.chat.id === highlighted),
  );
  const clearSearch = () => {
    setQuery("");
    setHighlighted(null);
  };
  const pickResult = ({ chat, match }: ChatSearchResult) => {
    showFoundMessage(match ? { turnId: match.turnId, query: messageQuery } : null);
    clearSearch();
    onSelect(chat.id);
  };
  const onSearchKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape" && query) {
      e.preventDefault();
      e.stopPropagation();
      clearSearch();
    } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && results.length > 0) {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setHighlighted(results[(active + step + results.length) % results.length]!.chat.id);
    } else if (e.key === "Enter" && results[active]) {
      e.preventDefault();
      pickResult(results[active]);
    }
  };

  return {
    query,
    searching,
    results,
    active,
    messageQuery,
    pickResult,
    onSearchKeyDown,
    clearSearch,
    setHighlighted,
    fetching: messageSearch.isFetching,
    changeQuery: (next: string) => {
      setQuery(next);
      setHighlighted(null);
    },
  };
}

type Search = ReturnType<typeof useChatSearch>;

export function ChatSearchInput({ search }: { search: Search }) {
  const searchRef = useRef<HTMLInputElement>(null);

  const { query, searching, results, active, onSearchKeyDown, clearSearch } = search;
  return (
    <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-(--sidebar-row-content-inset) text-sidebar-muted-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-focus-ring focus-within:ring-inset hover:bg-sidebar-row-hover hover:text-sidebar-foreground">
      <SearchIcon aria-hidden className="size-4 shrink-0" />
      <input
        ref={searchRef}
        type="search"
        value={query}
        placeholder="Search"
        aria-label="Search chats"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={searching && results.length > 0}
        aria-controls={searching && results.length > 0 ? "agent-search-results" : undefined}
        aria-activedescendant={searching && results[active] ? resultId(active) : undefined}
        onChange={(event) => search.changeQuery(event.target.value)}
        onKeyDown={onSearchKeyDown}
        className="min-w-0 flex-1 bg-transparent text-sm text-sidebar-foreground outline-none placeholder:text-sidebar-muted-foreground [&::-webkit-search-cancel-button]:hidden"
      />
      {searching ? (
        <button
          type="button"
          aria-label="Clear search"
          onClick={() => {
            clearSearch();
            searchRef.current?.focus();
          }}
          className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          <XIcon className="size-3" />
        </button>
      ) : null}
    </div>
  );
}

export function ChatSearchResults({
  search,
  chatId,
  now,
  settled,
  agentName,
}: {
  search: Search;
  chatId: string;
  now: number;
  settled: Conversation[];
  agentName: AgentName;
}) {
  const { results, active, setHighlighted, pickResult, messageQuery } = search;
  const settledIds = new Set(settled.map((c) => c.id));
  const tokens = messageTokens(messageQuery);
  const resultRow = (result: ChatSearchResult, index: number) => {
    const { chat: c, ranges, match } = result;
    const lit = index === active;
    const selected = c.id === chatId;
    const settled = settledIds.has(c.id);
    return (
      <li key={c.id} ref={lit ? scrollIntoView : undefined} role="presentation" className="py-0.5">
        <button
          id={resultId(index)}
          type="button"
          role="option"
          tabIndex={-1}
          aria-selected={lit}
          aria-current={selected ? "page" : undefined}
          onMouseMove={() => setHighlighted(c.id)}
          onClick={() => pickResult(result)}
          className={cn(
            "flex w-full min-w-0 cursor-pointer flex-col rounded-lg px-(--sidebar-row-content-inset) py-(--sidebar-content-inset) text-left outline-none",
            lit || selected
              ? "bg-sidebar-row-selected text-sidebar-foreground"
              : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
          )}
        >
          <span className="flex h-5 min-w-0 items-center gap-1.5 text-xs text-secondary-label">
            <AgentAvatar
              id={c.provider}
              agent={openClawAgentId(c.sessionId)}
              className={cn(
                "size-4 shrink-0",
                settled && !lit && !selected && "opacity-40 grayscale",
              )}
            />
            <span className="truncate">
              {agentName(c.provider, openClawAgentId(c.sessionId))}
              {settled ? " · Settled" : ""}
            </span>
            <span className="ms-auto shrink-0 ps-1 tabular-nums">
              {shortAgo(chatLastMessageAt(c), now)}
            </span>
          </span>
          <span className="mt-1 flex min-w-0 flex-col">
            <span
              className={cn(
                "min-w-0 truncate text-sm",
                !settled || lit || selected
                  ? "text-sidebar-foreground"
                  : "text-sidebar-foreground/70",
              )}
            >
              <Highlighted text={c.title} ranges={ranges} />
            </span>
            {match ? (
              <span className="mt-0.5 truncate text-xs text-secondary-label">
                <span
                  className={
                    match.role === "user" ? "text-info-foreground" : "text-success-foreground"
                  }
                >
                  {match.role === "user" ? "You:" : "Agent:"}
                </span>{" "}
                <Highlighted text={match.snippet} ranges={findTokenRanges(match.snippet, tokens)} />
              </span>
            ) : null}
          </span>
        </button>
      </li>
    );
  };

  return results.length > 0 ? (
    <ul id="agent-search-results" role="listbox" aria-label="Chat search results">
      {results.map(resultRow)}
    </ul>
  ) : (
    <p
      role="status"
      className="px-(--sidebar-row-content-inset) py-6 text-center text-xs text-sidebar-muted-foreground"
    >
      {search.fetching ? "Searching messages…" : "No chats found"}
    </p>
  );
}

function Highlighted({ text, ranges }: { text: string; ranges: readonly SearchRange[] }) {
  if (ranges.length === 0) return text;
  return splitSearchText(text, ranges).map((part) =>
    part.highlighted ? (
      <mark key={part.start} className="bg-transparent font-semibold text-sidebar-foreground">
        {part.text}
      </mark>
    ) : (
      part.text
    ),
  );
}
