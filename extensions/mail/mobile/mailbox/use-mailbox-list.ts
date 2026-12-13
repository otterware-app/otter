import { mailApi } from "../../client/api.ts";
import type { useLabels, useMessages } from "../../client/hooks.ts";
import { useHandlers } from "@otter/client/use-latest";
import type { FlashListRef } from "@shopify/flash-list";
import { useCallback, useMemo, useRef, useState } from "react";
import { LayoutAnimation } from "react-native";

import { usePreference } from "@otter/otter-mail-mobile/extension-kit/settings/preferences";
import type { RecoveryDraft } from "../draft-recovery.ts";
import { mailFailure } from "../mail-actions.tsx";
import { useScreenAction } from "../use-screen-action.ts";
import { listRows, mailboxMessages, toggle, unread, type Row } from "./rows.ts";

type Folder = {
  messages: ReturnType<typeof useMessages>;
  labels?: ReturnType<typeof useLabels>;
  drafts?: RecoveryDraft[];
  syncAccounts: string[];
};

export function useMailboxList({ messages, labels, drafts, syncAccounts }: Folder) {
  const list = useRef<FlashListRef<Row>>(null);
  const groupByDay = usePreference("otter:group-messages-by-day") !== "false";
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set());
  const all = useMemo(() => mailboxMessages(messages.data?.pages, drafts), [messages.data, drafts]);
  const listed = useMemo(() => (unreadOnly ? all.filter(unread) : all), [all, unreadOnly]);
  const rows = useMemo(
    () => listRows(listed, groupByDay ? collapsed : null),
    [listed, groupByDay, collapsed],
  );
  const { busy, run } = useScreenAction();

  const animate = useCallback((duration: number) => {
    list.current?.prepareForLayoutAnimationRender();
    LayoutAnimation.configureNext(LayoutAnimation.create(duration, "easeInEaseOut", "opacity"));
  }, []);
  const handlers = useHandlers({
    filter(onlyUnread: boolean) {
      if (onlyUnread === unreadOnly) return;
      animate(180);
      setUnreadOnly(onlyUnread);
    },
    toggleDay(day: number) {
      animate(300);
      setCollapsed((days) => toggle(days, day));
    },
    scrollTo(offset: number) {
      list.current?.scrollToOffset({ offset, animated: true });
    },
    syncNow() {
      void run("sync", async (stillHere) => {
        const results = await Promise.allSettled(
          [...new Set(syncAccounts)].map((id) => mailApi.syncAccount(id)),
        );
        if (!stillHere()) return;
        await Promise.all([messages.refetch(), labels?.refetch()]);
        const failed = results.find((result) => result.status === "rejected");
        if (failed && stillHere()) mailFailure(failed.reason);
      }).catch(mailFailure);
    },
    loadMore() {
      if (messages.hasNextPage && !messages.isFetching)
        void messages.fetchNextPage({ cancelRefetch: false }).catch(mailFailure);
    },
  });
  return {
    list,
    messages,
    all,
    listed,
    rows,
    unreadOnly,
    refreshing: Boolean(busy),
    animate,
    ...handlers,
  };
}

export type MailboxListState = ReturnType<typeof useMailboxList>;
