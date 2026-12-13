import type React from "react";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  useMessages,
  useCombinedMessages,
  useCombinedCounts,
  useDebouncedValue,
  useSearchMessages,
  useLabelResolver,
  useLabels,
  useSyncAccountLabels,
} from "@otter/client/mail/hooks";
import { useMailSearchProfile } from "@otter/client/mail/search-profile";
import { useCapabilities } from "@otter/client/mail/capabilities";
import { actedFrom, archiveFrom } from "@otter/client/mail/archive";
import { useCommandHandlers } from "../keybindings/dispatch";
import { ALL_MAIL_LABEL_ID, folderName, labelDisplayName } from "@otter/client/mail/label-names";
import type { MessageSummary } from "@otter/client/mail/types";
import { type CombinedList } from "@otter/client/mail/rows";
import { onePerConversation } from "@otter/client/mail/list-keys";
import { useSearchResults } from "./search/use-search-results";

export type SearchMode = {
  query: string;
  accountIds: string[];
  onQueryChange: (q: string) => void;
  onCommit: (q: string) => void;
  onExit: () => void;
  onScope: (accountIds: string[]) => void;
  focusRef: React.RefObject<HTMLInputElement | null>;
  messageOpen: boolean;
};

type ListSource = {
  accountId: string;
  alias?: string;
  labelId: string;
  combined: CombinedList | null;
  search?: SearchMode;
  selectedAccountId: string | null;
  selectedMessageId: string | null;
};

function useListFilter(viewKey: string, searching: boolean) {
  const [prevViewKey, setPrevViewKey] = useState(viewKey);
  const [mailboxMode, setMailboxMode] = useState<"all" | "unread">("all");
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterText, setFilterText] = useState("");
  const [filterStarred, setFilterStarred] = useState(false);
  const [filterAttachments, setFilterAttachments] = useState(false);
  const filterInputRef = useRef<HTMLInputElement>(null);
  if (viewKey !== prevViewKey) {
    setPrevViewKey(viewKey);
    if (filterOpen) setFilterOpen(false);
    if (filterText) setFilterText("");
    if (filterStarred) setFilterStarred(false);
    if (filterAttachments) setFilterAttachments(false);
  }
  const unreadOnly = mailboxMode === "unread" && !searching;
  const trimmedFilterText = filterText.trim();
  const delayed = useDebouncedValue(
    useMemo(() => ({ viewKey, text: trimmedFilterText }), [viewKey, trimmedFilterText]),
    120,
  );
  const debouncedFilterText = trimmedFilterText && delayed.viewKey === viewKey ? delayed.text : "";
  const hasViewFilterChips = filterStarred || filterAttachments;
  const viewFiltering = !searching && (debouncedFilterText.length > 0 || hasViewFilterChips);

  const focusFilter = useCallback(() => {
    filterInputRef.current?.focus();
    filterInputRef.current?.select();
  }, []);
  useLayoutEffect(() => {
    if (filterOpen && !searching) focusFilter();
  }, [filterOpen, searching, focusFilter]);
  const openViewFilter = () => {
    if (filterOpen) focusFilter();
    else setFilterOpen(true);
  };
  const closeViewFilter = () => {
    setFilterOpen(false);
    setFilterText("");
    setFilterStarred(false);
    setFilterAttachments(false);
  };
  const clearViewFilterValues = () => {
    setFilterText("");
    setFilterStarred(false);
    setFilterAttachments(false);
    setMailboxMode("all");
  };

  useCommandHandlers({
    "list.filter": () => {
      if (searching) return false;
      openViewFilter();
    },
  });
  return {
    filterOpen,
    filterText,
    setFilterText,
    filterStarred,
    setFilterStarred,
    filterAttachments,
    setFilterAttachments,
    filterInputRef,
    setMailboxMode,
    unreadOnly,
    trimmedFilterText,
    debouncedFilterText,
    viewFiltering,
    openViewFilter,
    closeViewFilter,
    clearViewFilterValues,
  };
}

export function useListMessages({
  accountId,
  alias,
  labelId,
  combined,
  search,
  selectedAccountId,
  selectedMessageId,
}: ListSource) {
  const isCombined = combined != null;
  const searching = search !== undefined;
  const profile = useMailSearchProfile()?.scopeKey;
  const viewKey = JSON.stringify([
    profile,
    accountId,
    alias,
    labelId,
    combined?.id,
    combined?.rules,
  ]);
  const filter = useListFilter(viewKey, searching);
  const { filterStarred, filterAttachments, unreadOnly, viewFiltering, debouncedFilterText } =
    filter;
  const liveSearchQuery = search?.query.trim() ?? "";
  const results = useSearchResults(liveSearchQuery, search?.accountIds ?? [], profile);

  const accountMessages = useMessages(
    isCombined || searching || viewFiltering ? null : accountId,
    labelId,
    alias,
  );
  const combinedMessages = useCombinedMessages(
    combined?.rules ?? [],
    isCombined && !searching && !viewFiltering,
  );
  const viewFilterScope = useMemo(
    () => ({
      labelId: isCombined ? undefined : labelId,
      rules: combined?.rules,
      unread: unreadOnly || undefined,
      starred: filterStarred || undefined,
      hasAttachments: filterAttachments || undefined,
    }),
    [isCombined, labelId, combined?.rules, unreadOnly, filterStarred, filterAttachments],
  );
  const viewFilterMessages = useSearchMessages(
    debouncedFilterText,
    isCombined ? null : (alias ?? accountId),
    viewFiltering,
    viewFilterScope,
  );
  const messagesQuery = searching
    ? results.result
    : viewFiltering
      ? viewFilterMessages
      : isCombined
        ? combinedMessages
        : accountMessages;

  const allMessages: MessageSummary[] = useMemo(() => {
    const pages: { messages: MessageSummary[] }[] = messagesQuery.data?.pages ?? [];
    return onePerConversation(pages.flatMap((p) => p.messages));
  }, [messagesQuery.data]);

  // The reader can mark this row read while Unread is selected. Keep it until the reader moves on.
  const filteredMessages = useMemo(
    () =>
      unreadOnly && !viewFiltering
        ? allMessages.filter(
            (m) =>
              (m.threadUnread ?? m.unread) ||
              (m.id === selectedMessageId &&
                (m.accountId ?? accountId) === (selectedAccountId ?? accountId)),
          )
        : allMessages,
    [unreadOnly, viewFiltering, allMessages, selectedMessageId, selectedAccountId, accountId],
  );
  const scope = JSON.stringify([
    viewKey,
    search?.accountIds,
    search?.query.trim(),
    debouncedFilterText,
    filterStarred,
    filterAttachments,
    unreadOnly,
  ]);
  const isLoading = searching
    ? filteredMessages.length === 0 && results.loading
    : messagesQuery.isLoading;

  return {
    filter,
    filteredMessages,
    scope,
    isLoading,
    liveSearchQuery,
    remoteSearch: results.remote,
    messagesQuery,
    searchStatus: results.status,
  };
}

export function useListLabels({
  accountId,
  alias,
  labelId,
  combined,
  accountIds,
  search,
}: Omit<ListSource, "selectedMessageId" | "selectedAccountId"> & { accountIds: string[] }) {
  const isCombined = combined != null;
  const searching = search !== undefined;
  const resolveLabel = useLabelResolver(isCombined || searching ? accountIds : [accountId]);
  const listLabel = isCombined || searching ? undefined : resolveLabel(accountId, labelId);
  const listCapabilities = useCapabilities(accountId);
  const archiveSourceOf = useCallback(
    (labels: string[]) => archiveFrom(labels, listLabel, listCapabilities),
    [listLabel, listCapabilities],
  );
  // A custom mailbox has no single "active account" to drive per-account label
  // sync (see useAccountSync), so the header's counts need their own refresh loop.
  useSyncAccountLabels(accountIds, isCombined);

  // Header title + "N messages, M unread". Combined counts come from the local
  // store (rules can't be summed from Gmail's per-label counters); account mode
  // still uses Gmail's own label counters.
  // All Mail has no Gmail label (so no counters): count it from the store too.
  const allMailRules =
    !isCombined && labelId === ALL_MAIL_LABEL_ID ? [{ accountId, allOf: [], noneOf: [] }] : [];
  const [combinedCounts] = useCombinedCounts([isCombined ? (combined?.rules ?? []) : allMailRules]);
  const aliasLabels = useLabels(alias && !isCombined ? accountId : null, alias).data;
  const activeLabel = alias
    ? aliasLabels?.find((l) => l.id === labelId)
    : resolveLabel(accountId, labelId);
  const listName = combined
    ? combined.name
    : (folderName(labelId, listCapabilities) ??
      (activeLabel ? labelDisplayName(activeLabel) : null));
  const { mailboxTotal, mailboxUnread } =
    isCombined || allMailRules.length > 0
      ? {
          mailboxTotal: combinedCounts.total,
          mailboxUnread: combinedCounts.unread,
        }
      : { mailboxTotal: activeLabel?.total ?? 0, mailboxUnread: activeLabel?.unread ?? 0 };

  // The same set for a mailbox each render, so its rows can skip re-rendering.
  const viewLabelIds = useMemo(() => {
    if (searching || !combined) return null;
    const byOwner = new Map<string, Set<string>>();
    for (const rule of combined.rules) {
      const ids = byOwner.get(rule.accountId) ?? new Set<string>();
      for (const id of rule.allOf) ids.add(id);
      byOwner.set(rule.accountId, ids);
    }
    return byOwner;
  }, [searching, combined]);
  const listLabelIds = useMemo(() => new Set([labelId]), [labelId]);
  const viewLabelIdsFor = (ownerId: string): ReadonlySet<string> => {
    if (searching) return EMPTY_LABELS;
    if (viewLabelIds) return viewLabelIds.get(ownerId) ?? EMPTY_LABELS;
    return listLabelIds;
  };
  const fromFor = (ownerId: string) => actedFrom(viewLabelIdsFor(ownerId));

  return {
    resolveLabel,
    listCapabilities,
    archiveSourceOf,
    viewLabelIdsFor,
    fromFor,
    listName,
    mailboxTotal,
    mailboxUnread,
    moveContextLabelId: searching || isCombined ? null : labelId,
  };
}

const EMPTY_LABELS: ReadonlySet<string> = new Set();

export type ListLabels = ReturnType<typeof useListLabels>;
