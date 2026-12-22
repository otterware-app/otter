import { LocalDrafts } from "./compose/local-drafts";
import { useHandlers } from "@otter/client/use-latest";
import type React from "react";
import type { ReactNode } from "react";
import { memo, useEffect, useMemo } from "react";
import { useUnreadStyle } from "@otter/otter-web/extension-kit/theme/interface-settings";
import { ScrollArea } from "@otter/ui/components/scroll-area";
import { addressesOf } from "../client/send-from.ts";
import type { MailAccount, MessageSummary } from "../client/types.ts";
import { type CombinedList } from "../client/rows.ts";
import { listPlaceholder, RetryPage } from "./list-placeholder";
import { startThreadDrag } from "./thread-drag";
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

type ListMessages = ReturnType<typeof useListMessages>;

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
  const triage = useTriage();
  const labels = useListLabels(props);
  const list = useListMessages(props);
  const { filter, filteredMessages, scope, isLoading, messagesQuery } = list;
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
  useNextPageNearEnd(list, nearEnd);
  const { listName, moveContextLabelId, resolveLabel, archiveSourceOf, viewLabelIdsFor } = labels;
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
      startThreadDrag(e, rows, accountId, moveContextLabelId);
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

  const placeholder = listPlaceholder({
    list,
    listName,
    accountId,
    accounts,
    combined,
    search,
    onGlobalSearch,
  });
  const draftsAccountIds = localDraftAccountIds(props);
  return (
    <div data-mail-list-pane="" className="relative flex h-full min-w-0 flex-col">
      <ListHeader
        labels={labels}
        filter={filter}
        searchStatus={list.searchStatus}
        search={search}
        accounts={accounts}
        headerLeading={props.headerLeading}
        headerTrailing={props.headerTrailing}
        onGlobalSearch={onGlobalSearch}
        empty={!filteredMessages.length && !isLoading}
        focusFirstVisible={navigation.focusFirstVisible}
      />
      {draftsAccountIds ? (
        <LocalDrafts
          accounts={accounts}
          accountIds={draftsAccountIds}
          alias={alias}
          filter={filter.trimmedFilterText}
        />
      ) : null}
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
        {placeholder ?? (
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
            <NextPageStatus messagesQuery={messagesQuery} />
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

function useNextPageNearEnd(
  { messagesQuery, awaitingQuery, isLoading }: ListMessages,
  nearEnd: boolean,
) {
  const wanted = nearEnd && !awaitingQuery && !isLoading;
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = messagesQuery;
  const canFetch = hasNextPage && !isFetchingNextPage && !isFetchNextPageError;
  useEffect(() => {
    if (wanted && canFetch) void fetchNextPage({ cancelRefetch: false });
  }, [wanted, canFetch, fetchNextPage]);
}

function localDraftAccountIds({ search, combined, labelId, accountId }: MessageListProps) {
  if (search) return null;
  if (!combined) return labelId === "DRAFT" ? [accountId] : null;
  const { rules } = combined;
  const onlyDrafts = rules.length > 0 && rules.every((rule) => rule.allOf.includes("DRAFT"));
  return onlyDrafts ? rules.map((rule) => rule.accountId) : null;
}

function NextPageStatus({ messagesQuery }: Pick<ListMessages, "messagesQuery">) {
  const { isFetchingNextPage, isFetchNextPageError, fetchNextPage } = messagesQuery;
  if (isFetchingNextPage) return <LoadingMoreRows />;
  return isFetchNextPageError ? <RetryPage onRetry={() => void fetchNextPage()} /> : null;
}

function LoadingMoreRows() {
  return (
    <div className="flex items-center justify-center gap-workspace py-3">
      <span
        className="size-1.5 shrink-0 rounded-full bg-primary animate-status-pulse"
        aria-hidden
      />
      <span className="text-xs text-muted-foreground">Loading more</span>
    </div>
  );
}

/** Memoized: the home view re-renders on every pane toggle, which this skips. */
export const MessageList = memo(MessageListView);
