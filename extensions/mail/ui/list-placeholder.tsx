import { EmptyState } from "@otter/ui/components/empty-state";
import { Button } from "@otter/ui/components/button";
import { Spinner } from "@otter/ui/components/spinner";
import { InboxIcon, SearchXIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { MailAccount } from "../client/types.ts";
import type { CombinedList } from "../client/rows.ts";
import { SearchEmptyState } from "./search-header";
import { SignedOutMailbox } from "./signed-out-mailbox";
import type { SearchMode, useListMessages } from "./use-list-messages";

type ListMessages = ReturnType<typeof useListMessages>;

type PlaceholderProps = {
  list: ListMessages;
  listName: string | null;
  accountId: string;
  accounts: MailAccount[];
  combined: CombinedList | null;
  search?: SearchMode;
  onGlobalSearch?: (q?: string) => void;
};

export function listPlaceholder(props: PlaceholderProps): ReactNode {
  const { list, search } = props;
  const empty = list.filteredMessages.length === 0;
  const signedOut =
    props.combined || search
      ? undefined
      : props.accounts.find((account) => account.id === props.accountId && account.signedOut);

  if (empty && signedOut) return <SignedOutMailbox account={signedOut} />;
  if (list.isLoading) return <ListSkeleton />;
  if (search && list.awaitingQuery)
    return (
      <SearchEmptyState
        accounts={props.accounts}
        scope={search.accountIds}
        onPickQuery={(q) => {
          list.searchStatus.setCommittedQuery(q);
          search.onQueryChange(q);
          search.onCommit(q);
        }}
      />
    );
  return empty ? emptyListReason(props) : null;
}

function emptyListReason(props: PlaceholderProps): ReactNode {
  const { search, list } = props;
  const { messagesQuery, remoteSearch, filter } = list;
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = messagesQuery;
  if (isFetchingNextPage) return <LoadingMoreMail />;
  if (isFetchNextPageError) return <RetryPage onRetry={() => void fetchNextPage()} />;
  if (hasNextPage) return <LoadingMoreMail />;
  if (search) return <NoSearchResults remote={remoteSearch} />;
  if (filter.viewFiltering) return <NoFilterMatches {...props} />;
  return (
    <EmptyState
      className="h-full px-6"
      icon={InboxIcon}
      title={filter.unreadOnly ? "No unread messages" : "No messages"}
    />
  );
}

const SKELETON_ROWS = ["row-1", "row-2", "row-3", "row-4", "row-5", "row-6", "row-7", "row-8"];

function ListSkeleton() {
  return (
    <div className="flex flex-col gap-0">
      {SKELETON_ROWS.map((key) => (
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
  );
}

export function RetryPage({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex items-center justify-center py-3">
      <Button size="sm" variant="outline" onClick={onRetry}>
        Retry loading more mail
      </Button>
    </div>
  );
}

function LoadingMoreMail() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-workspace px-6 text-center">
      <Spinner />
      <span className="text-sm text-muted-foreground">Loading more mail…</span>
    </div>
  );
}

function NoSearchResults({ remote }: { remote: ListMessages["remoteSearch"] }) {
  const { title, description } = remote.isError
    ? {
        title: "Search failed",
        description: String(remote.error?.message ?? "The mail server didn't answer."),
      }
    : {
        title: "No messages matched your search",
        description: "Try different words or adjust your filters.",
      };
  return (
    <EmptyState
      className="h-full px-8"
      icon={SearchXIcon}
      title={title}
      description={description}
    />
  );
}

function NoFilterMatches({ list, listName, onGlobalSearch }: PlaceholderProps) {
  const { trimmedFilterText, clearViewFilterValues } = list.filter;
  return (
    <EmptyState
      className="h-full px-6"
      icon={SearchXIcon}
      title={`No matches in ${listName || "this list"}`}
      description="Only messages in this view are shown while filtering."
      actions={
        <div className="flex flex-wrap items-center justify-center gap-workspace">
          {trimmedFilterText && onGlobalSearch ? (
            <Button size="sm" variant="primary" onClick={() => onGlobalSearch(trimmedFilterText)}>
              Search all mail
            </Button>
          ) : null}
          <Button size="sm" variant="outline" onClick={clearViewFilterValues}>
            Clear filter
          </Button>
        </div>
      }
    />
  );
}
