import { LocalDrafts } from "./compose/local-drafts";
import { isDraftRow } from "../client/list-keys.ts";
import { useHandlers } from "@otter/client/use-latest";
import type React from "react";
import type { ReactNode } from "react";
import { memo, useEffect, useMemo } from "react";
import { useUnreadStyle } from "@otter/otter-web/extension-kit/theme/interface-settings";
import { EmptyState } from "@otter/ui/components/empty-state";
import { ScrollArea } from "@otter/ui/components/scroll-area";
import { InboxIcon, SearchXIcon } from "lucide-react";
import { SignedOutMailbox } from "./signed-out-mailbox";
import { SearchEmptyState } from "./search-header";
import { senderLabel } from "../client/address.ts";
import { addressesOf } from "../client/send-from.ts";
import type { MailAccount, MessageSummary } from "../client/types.ts";
import { type CombinedList } from "../client/rows.ts";
import { setThreadDragImage, writeThreadDrag } from "./thread-drag";
import { Button } from "@otter/ui/components/button";
import { Spinner } from "@otter/ui/components/spinner";
import { ListHeader, MessageDayHeader } from "./list-header";
import { useListLabels, useListMessages, type SearchMode } from "./use-list-messages";
import { ListLabelCommands } from "./list-label-commands";
import {
  useListActions,
  SelectionMenu,
  SelectionToolbar,
  DeleteConversations,
} from "./list-actions";
import { useListNavigation, type ListNavigationProps } from "./use-list-navigation";
import { useListPrefetch } from "./use-list-prefetch";
import { useTriage } from "./use-triage";
import { useVirtualList } from "./use-virtual-list";
import { ListRow, ThreadMessageRow } from "./message-row";

type MessageListProps = ListNavigationProps & {
  headerTrailing?: ReactNode;
  headerLeading?: ReactNode;
  labelId: string;
  combined: CombinedList | null;
  accountIds: string[];
  accounts: MailAccount[];
  onOpenChat?: () => void;
  onGlobalSearch?: (q?: string) => void;
  search?: SearchMode;
};

function MessageListView(props: MessageListProps) {
  const {
    accountId,
    accountIds,
    alias,
    labelId,
    combined,
    accounts,
    search,
    onOpenChat,
    onGlobalSearch,
    onSelectMessage,
    onDeselect,
  } = props;
  const unreadStyle = useUnreadStyle();
  const isCombined = combined != null;
  const signedOutAccount = accounts.find(
    (account) => account.id === accountId && account.signedOut,
  );
  const triage = useTriage();
  const labels = useListLabels(props);
  const {
    filter,
    filteredMessages,
    scope,
    isLoading,
    liveSearchQuery,
    remoteSearch,
    messagesQuery,
    searchStatus,
  } = useListMessages(props);
  const navigation = useListNavigation(props, filteredMessages, scope, triage);
  const {
    visible,
    entries,
    groupByDay,
    selectedKey,
    focusedMessageId,
    expanded,
    scrollRef,
    keyboardNavRef,
    checkedCount,
    toggleDay,
  } = navigation;
  const { selection, deleteForever, confirmDelete } = useListActions({
    accountId,
    labelId,
    labels,
    navigation,
    triage,
    onDeselect,
    onOpenChat,
  });
  const prefetch = useListPrefetch(visible, accountId, alias);
  const virtual = useVirtualList({
    entries,
    scope,
    accountId,
    expanded,
    scrollRef,
    keyboardNavRef,
    selectedKey: navigation.scrollTarget,
  });
  const { items, listInnerRef, fullWidthRows, paddingTop, paddingBottom, nearEnd, onListScroll } =
    virtual;
  const emptySearch = !!search && !liveSearchQuery;
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = messagesQuery;
  useEffect(() => {
    if (
      emptySearch ||
      isLoading ||
      !nearEnd ||
      !hasNextPage ||
      isFetchingNextPage ||
      isFetchNextPageError
    )
      return;
    void fetchNextPage({ cancelRefetch: false });
  }, [
    emptySearch,
    isLoading,
    nearEnd,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    fetchNextPage,
  ]);

  const retryPage =
    isFetchNextPageError && !isFetchingNextPage ? (
      <div className="flex items-center justify-center py-3">
        <Button size="sm" variant="outline" onClick={() => void fetchNextPage()}>
          Retry loading more mail
        </Button>
      </div>
    ) : null;
  const { listName, moveContextLabelId, resolveLabel, archiveSourceOf, viewLabelIdsFor } = labels;
  const { viewFiltering, trimmedFilterText, clearViewFilterValues, unreadOnly } = filter;
  const { setCommittedQuery } = searchStatus;
  const inInboxContext = !search && labelId === "INBOX";
  const addressesByAccount = useMemo(
    () => new Map(accounts.map((a) => [a.id, addressesOf(a)])),
    [accounts],
  );
  const ownAddressesOf = (owner: string) => addressesByAccount.get(owner) ?? [owner];

  const rowHandlers = useHandlers({
    toggleChecked: navigation.toggleChecked,
    toggleExpanded: navigation.toggleExpanded,
    rowClick: navigation.rowClick,
    open: (m: MessageSummary) => onSelectMessage(m.id, m.accountId ?? accountId),
    prefetch,
    deleteForever,
    deselect: onDeselect,
    advance: navigation.advanceIfOpen,
    chatAgent: (m: MessageSummary) => {
      navigation.openMessage(m);
      onOpenChat?.();
    },
    selectAll: navigation.selectAll,
    dragStart(e: React.DragEvent, message: MessageSummary) {
      const rows = navigation.checked(message) ? navigation.checkedRows : [message];
      if (rows.some(isDraftRow)) {
        e.preventDefault();
        return;
      }
      writeThreadDrag(e.dataTransfer, {
        threads: rows.map((m) => ({
          accountId: m.accountId ?? accountId,
          threadId: m.threadId || m.id,
        })),
        fromLabelId: moveContextLabelId,
      });
      setThreadDragImage(
        e.dataTransfer,
        rows.length > 1
          ? { title: `${rows.length} conversations` }
          : {
              title: senderLabel(
                message.fromName,
                message.fromEmail,
                message.accountId ?? accountId,
              ),
              subtitle: message.subject || "(no subject)",
            },
      );
    },
  });
  const renderMessage = (message: MessageSummary, key: string) => {
    const checked = navigation.checked(message);
    const selected = selectedKey === key;
    const replies = navigation.threadMessagesOf(message);
    return (
      <div className="message-list-group" key={key} data-virtual-key={key}>
        <ListRow
          viewLabelIds={viewLabelIdsFor(message.accountId ?? accountId)}
          message={message}
          selected={selected && !focusedMessageId}
          checked={checked}
          selecting={checkedCount > 0}
          selectionMenu={checked ? <SelectionMenu {...selection} /> : undefined}
          expanded={navigation.isExpanded(message)}
          accountId={accountId}
          ownAddresses={ownAddressesOf(message.accountId ?? accountId)}
          resolveLabel={resolveLabel}
          combined={combined}
          accounts={accounts}
          showInboxChip={!inInboxContext}
          archiveFrom={archiveSourceOf}
          unreadStyle={unreadStyle}
          handlers={rowHandlers}
          triage={triage}
        />
        {replies.length > 0 ? (
          <div
            className={
              fullWidthRows
                ? "flex flex-col pl-(--workspace-gap)"
                : "flex flex-col gap-workspace pt-(--workspace-gap) pl-(--workspace-gap)"
            }
          >
            {replies.map((reply) => (
              <ThreadMessageRow
                key={reply.id}
                message={reply}
                selected={selected && focusedMessageId === reply.id}
                onClick={() => navigation.openThreadMessage(message, reply)}
              />
            ))}
          </div>
        ) : null}
      </div>
    );
  };

  return (
    <div data-mail-list-pane="" className="relative flex h-full min-w-0 flex-col">
      <ListHeader
        labels={labels}
        filter={filter}
        searchStatus={searchStatus}
        search={search}
        accounts={accounts}
        headerLeading={props.headerLeading}
        headerTrailing={props.headerTrailing}
        onGlobalSearch={onGlobalSearch}
        empty={!filteredMessages.length && !isLoading}
        focusFirstVisible={navigation.focusFirstVisible}
      />
      {!search &&
        (combined
          ? combined.rules.length > 0 && combined.rules.every((r) => r.allOf.includes("DRAFT"))
          : labelId === "DRAFT") && (
          <LocalDrafts
            accounts={accounts}
            accountIds={combined ? combined.rules.map((r) => r.accountId) : [accountId]}
            alias={alias}
            filter={trimmedFilterText}
          />
        )}
      <ScrollArea
        ref={scrollRef}
        data-group-messages-by-day={groupByDay || undefined}
        data-full-width-rows={fullWidthRows || undefined}
        data-selecting={checkedCount > 0 || undefined}
        onScroll={onListScroll}
        className="flex-1 rounded-(--workspace-pane-radius)"
        contentClassName={filteredMessages.length === 0 ? "h-full" : undefined}
        viewportClassName="message-list-scroll scroll-edges"
      >
        {signedOutAccount && !isCombined && !search && filteredMessages.length === 0 ? (
          <SignedOutMailbox account={signedOutAccount} />
        ) : isLoading ? (
          <div className="flex flex-col gap-0">
            {["row-1", "row-2", "row-3", "row-4", "row-5", "row-6", "row-7", "row-8"].map((key) => (
              <div key={key} className="message-list-group">
                <div className="message-list-row flex flex-col gap-2.5">
                  <div className="flex items-center gap-workspace">
                    <div className="size-4 shrink-0 animate-skeleton rounded-sm bg-secondary" />
                    <div className="h-3 w-32 animate-skeleton rounded-full bg-secondary" />
                  </div>
                  <div className="h-3.5 w-48 animate-skeleton rounded-full bg-accent-surface" />
                  <div className="h-3 w-40 animate-skeleton rounded-full bg-accent-surface" />
                </div>
              </div>
            ))}
          </div>
        ) : search && !liveSearchQuery ? (
          <SearchEmptyState
            accounts={accounts}
            scope={search.accountIds}
            onPickQuery={(q) => {
              setCommittedQuery(q);
              search.onQueryChange(q);
              search.onCommit(q);
            }}
          />
        ) : filteredMessages.length === 0 && retryPage ? (
          retryPage
        ) : filteredMessages.length === 0 && (hasNextPage || isFetchingNextPage) ? (
          <div className="flex h-full flex-col items-center justify-center gap-workspace px-6 text-center">
            <Spinner />
            <span className="text-sm text-muted-foreground">Loading more mail…</span>
          </div>
        ) : search && filteredMessages.length === 0 ? (
          <EmptyState
            className="h-full px-8"
            icon={SearchXIcon}
            title={remoteSearch.isError ? "Search failed" : "No messages matched your search"}
            description={
              remoteSearch.isError
                ? String(remoteSearch.error?.message ?? "The mail server didn't answer.")
                : "Try different words or adjust your filters."
            }
          />
        ) : viewFiltering && filteredMessages.length === 0 ? (
          <EmptyState
            className="h-full px-6"
            icon={SearchXIcon}
            title={`No matches in ${listName || "this list"}`}
            description="Only messages in this view are shown while filtering."
            actions={
              <div className="flex flex-wrap items-center justify-center gap-workspace">
                {trimmedFilterText && onGlobalSearch ? (
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => onGlobalSearch(trimmedFilterText)}
                  >
                    Search all mail
                  </Button>
                ) : null}
                <Button size="sm" variant="outline" onClick={clearViewFilterValues}>
                  Clear filter
                </Button>
              </div>
            }
          />
        ) : filteredMessages.length === 0 ? (
          <EmptyState
            className="h-full px-6"
            icon={InboxIcon}
            title={unreadOnly ? "No unread messages" : "No messages"}
          />
        ) : (
          <div ref={listInnerRef} style={{ paddingTop, paddingBottom }}>
            {items.map((entry) =>
              entry.kind === "day" ? (
                <div key={entry.key} data-virtual-key={entry.key}>
                  <MessageDayHeader
                    group={entry.group}
                    collapsed={entry.collapsed}
                    onToggle={() => toggleDay(entry.group)}
                  />
                </div>
              ) : (
                renderMessage(entry.message, entry.key)
              ),
            )}
            {retryPage}
            {isFetchingNextPage ? (
              <div className="flex items-center justify-center gap-workspace py-3">
                <span
                  className="size-1.5 shrink-0 rounded-full bg-primary animate-status-pulse"
                  aria-hidden
                />
                <span className="text-xs text-muted-foreground">Loading more</span>
              </div>
            ) : null}
          </div>
        )}
      </ScrollArea>

      <SelectionToolbar {...selection} />
      <DeleteConversations {...confirmDelete} />
      <ListLabelCommands
        accountId={accountId}
        accountIds={accountIds}
        labels={labels}
        navigation={navigation}
        triage={triage}
      />
    </div>
  );
}

/** Memoized: the home view re-renders on every pane toggle, which this skips. */
export const MessageList = memo(MessageListView);
