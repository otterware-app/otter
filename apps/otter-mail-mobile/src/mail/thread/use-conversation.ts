import { useModifyThread, useSyncStatus, useThread } from "@otter/client/mail/hooks";
import type { MessageSummary } from "@otter/client/mail/types";
import { useEffect, useMemo, useRef, useState } from "react";

import { useMailboxes } from "../mailboxes.ts";
import { conversation, readKey, type ThreadTarget } from "./conversation.ts";

const NOTIFICATION_SYNC_WAIT_MS = 12_000;
const empty: MessageSummary[] = [];

export function useConversation(target: ThreadTarget) {
  const { thread, message, tap, error } = target;
  const mailboxes = useMailboxes();
  const mailbox = mailboxes.mailboxes.find(({ look }) => look.id === target.account);
  const accountId = mailbox?.account.id;
  const notified = target.source === "notification";
  const result = useThread(
    !error && thread && accountId ? accountId : null,
    !error && thread ? thread : null,
    mailbox?.alias,
    notified ? { hydrate: true, fullThread: target.full === "1", messageId: message } : undefined,
  );
  const { refetch, isFetching } = result;
  const messages = result.data ?? empty;
  const threadData = useMemo(() => conversation(messages, thread), [messages, thread]);
  const missing = Boolean(message && !messages.some((entry) => entry.id === message));
  const resolveTarget = Boolean(notified && !error && thread && (!threadData || missing));
  const syncing = useSyncStatus(
    resolveTarget ? (accountId ?? null) : null,
    (status) => status.syncing,
  );
  const [expired, setExpired] = useState<string>();
  const syncKey = JSON.stringify([thread, message, tap]);
  const waiting = resolveTarget && syncing === true;
  const pending = useRef<string | null>(null);
  const lastTap = useRef(tap);

  useEffect(() => {
    if (!tap || tap === lastTap.current) return;
    lastTap.current = tap;
    if (!error && accountId && thread) void refetch();
  }, [accountId, error, refetch, tap, thread]);

  useEffect(() => {
    if (!waiting) return;
    pending.current = syncKey;
    const timer = setTimeout(() => setExpired(syncKey), NOTIFICATION_SYNC_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waiting, syncKey]);

  useEffect(() => {
    // A notification can open an account other than the one the inbox is refreshing.
    if (resolveTarget && syncing === false && pending.current === syncKey && !isFetching) {
      pending.current = null;
      void refetch();
    }
  }, [syncKey, syncing, isFetching, resolveTarget, refetch]);

  const { mutate: modify } = useModifyThread();
  const marked = useRef<string | undefined>(undefined);
  const read = readKey(target, messages, isFetching || (waiting && expired !== syncKey));
  const summary = threadData?.summary;
  useEffect(() => {
    if (!read || read === marked.current || !accountId || !summary) return;
    marked.current = read;
    if (summary.threadUnread)
      modify({ accountId, threadId: summary.threadId, removeLabelIds: ["UNREAD"] });
  }, [accountId, summary, modify, read]);

  return {
    mailbox,
    mailboxes,
    result,
    threadData,
    waiting: waiting && expired !== syncKey,
    missingNotice: Boolean(
      notified && missing && result.isSuccess && !isFetching && (!waiting || expired === syncKey),
    ),
  };
}
