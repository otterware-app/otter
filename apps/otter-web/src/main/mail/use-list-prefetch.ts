import { useLatest } from "@otter/client/use-latest";
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { mailApi } from "@otter/client/mail/api";
import { prefetchMessage, queryKeys, threadQuery } from "@otter/client/mail/hooks";
import type { MessageSummary } from "@otter/client/mail/types";

import { warmListCache } from "./list-cache";
import { rowKey } from "./list-selection";

export function useListPrefetch(
  visibleMessages: MessageSummary[],
  accountId: string,
  alias?: string,
) {
  const qc = useQueryClient();
  const prefetchSig = JSON.stringify(visibleMessages.slice(0, 15).map((m) => rowKey(m, accountId)));
  const visibleMessagesRef = useLatest(visibleMessages);
  /* oxlint-disable react/exhaustive-effect-dependencies -- Re-run batch local prefetch only when visible top ids change. */
  useEffect(() => {
    const top = visibleMessagesRef.current.slice(0, 15);
    if (top.length === 0) return;
    const missing = top.filter(
      (m) => !qc.getQueryState(queryKeys.message(m.accountId ?? accountId, m.id)),
    );
    if (missing.length === 0) return;
    const accounts = qc.getQueryData(queryKeys.accounts());
    let cancelled = false;
    void mailApi
      .getCachedMessages({
        items: missing.map((m) => ({
          accountId: m.accountId ?? accountId,
          messageId: m.id,
          threadId: m.threadId || m.id,
        })),
        alias,
      })
      .then((res) => {
        if (!cancelled && qc.getQueryData(queryKeys.accounts()) === accounts)
          warmListCache(qc, res, alias);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [prefetchSig, accountId, alias, qc, visibleMessagesRef]);

  /* oxlint-enable react/exhaustive-effect-dependencies */
  return (message: MessageSummary) => {
    const owner = message.accountId ?? accountId;
    void prefetchMessage(qc, owner, message.id);
    void qc.prefetchQuery(threadQuery(owner, message.threadId || message.id, alias));
  };
}
