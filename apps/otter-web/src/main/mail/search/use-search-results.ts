import { useMemo, useState } from "react";
import { useDebouncedValue, useMailSearch } from "@otter/client/mail/hooks";
import { onePerConversation } from "@otter/client/mail/list-keys";
import { searchOwner, settledQuery } from "./scope";

export function useSearchResults(query: string, accounts: string[], profile: string | undefined) {
  const owner = searchOwner(profile, accounts);
  const [commit, setCommit] = useState<{ owner: string; query: string }>();
  const localQuery = settledQuery(query, useDebouncedValue(query, 120));
  const remoteQuery = settledQuery(
    query,
    useDebouncedValue(query, 380),
    commit?.owner === owner ? commit.query : undefined,
  );
  const local = useMailSearch(localQuery, accounts, !!localQuery, true);
  const remote = useMailSearch(remoteQuery, accounts, !!remoteQuery, false);
  const remoteReady = !!remoteQuery && remote.data !== undefined;
  const remotePending =
    !!query &&
    (!remoteQuery ||
      (!remote.isError && (!remoteReady || (remote.isFetching && !remote.isFetchingNextPage))));
  const localResultCount = useMemo(() => {
    if (!localQuery) return 0;
    return onePerConversation((local.data?.pages ?? []).flatMap((page) => page.messages)).length;
  }, [localQuery, local.data]);

  return {
    result: remoteReady ? remote : local,
    remote,
    loading: !!query && (!localQuery || local.isLoading || remotePending) && !remoteReady,
    status: {
      firstSearchPage: remoteReady ? remote.data?.pages[0] : undefined,
      localResultCount,
      remotePending,
      searchFailed: remoteReady
        ? [...new Set(remote.data?.pages.flatMap((page) => page.failed ?? []))]
        : [],
      setCommittedQuery: (text: string) => setCommit({ owner, query: text }),
    },
  };
}
