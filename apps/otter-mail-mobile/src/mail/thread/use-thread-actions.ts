import { pickAdvanceTarget } from "@otter/client/mail/advance-direction";
import type { ListMessagesResult } from "@otter/client/mail/api";
import { queryKeys, useLabels } from "@otter/client/mail/hooks";
import type { MessageSummary } from "@otter/client/mail/types";
import { useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { useRouter, useSegments } from "expo-router";

import { leavesList } from "../folder-actions.ts";
import {
  confirmDelete,
  mailFailure,
  useMailActions,
  type LabelPicker,
  type MailAction,
} from "../mail-actions.tsx";
import type { Mailbox } from "../mailboxes.ts";
import { useScreenAction } from "../use-screen-action.ts";

export type Compose = (
  mode: "reply" | "replyAll" | "forward" | "draft",
  message: MessageSummary,
) => void;

export function useThreadActions(mailbox: Mailbox, label: string, summary: MessageSummary) {
  const { account, alias, look } = mailbox;
  const router = useRouter();
  const route = useSegments()[0] === "search" ? "/search/thread" : "/thread";
  const queries = useQueryClient();
  const labels = useLabels(account.id, alias).data ?? [];
  const actions = useMailActions(account, label, labels);
  const screen = useScreenAction();

  const compose: Compose = (mode, message) => {
    const thread = message.threadId || summary.threadId;
    router.push({
      pathname: "/compose",
      params:
        mode === "draft"
          ? { account: look.id, draft: message.id, thread }
          : { account: look.id, replyTo: message.id, mode, thread },
    });
  };

  function back() {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }

  function act(action: MailAction) {
    if (!leavesList.has(action)) {
      void actions.run(action, [summary]).catch(mailFailure);
      return;
    }
    const current = screen.capture();
    function perform() {
      if (!current()) return;
      void screen
        .run(action, async (stillHere) => {
          // Look up the next row before the optimistic edit removes this one.
          const rows =
            queries
              .getQueryData<InfiniteData<ListMessagesResult>>(
                queryKeys.messages(account.id, label, alias),
              )
              ?.pages.flatMap((page) => page.messages) ?? [];
          const index = rows.findIndex(({ threadId }) => threadId === summary.threadId);
          const next = index >= 0 ? pickAdvanceTarget(rows, index) : null;
          if (!(await actions.run(action, [summary])) || !stillHere()) return;
          if (next)
            router.replace({
              pathname: route,
              params: { account: look.id, label, thread: next.threadId },
            });
          else back();
        })
        .catch(mailFailure);
    }
    if (action === "delete" || action === "discard")
      confirmDelete(1, action === "discard", perform);
    else perform();
  }

  function changeLabel(kind: LabelPicker, id: string) {
    void screen
      .run(kind, async (stillHere) => {
        const changed = await actions.changeLabel(kind, id, [summary]);
        if (changed && stillHere() && kind === "move" && id !== label) back();
      })
      .catch(mailFailure);
  }
  return { labels, act, compose, changeLabel, canArchive: actions.canArchive(summary) };
}
