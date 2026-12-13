import type { MailAccount, MailLabel, MessageSummary } from "@otter/client/mail/types";
import { useHandlers } from "@otter/client/use-latest";
import type { SwipeAction } from "@otter/ui-native/components/swipe-row";
import type { useTheme } from "@otter/ui-native/theme";
import { useMemo } from "react";

import { folderActions, leavesList } from "../folder-actions.ts";
import {
  confirmDelete,
  mailFailure,
  useMailActions,
  type LabelPicker,
  type MailAction,
} from "../mail-actions.tsx";
import { useScreenAction } from "../use-screen-action.ts";

export function useListActions(
  account: MailAccount,
  label: string,
  labels: MailLabel[],
  animate?: (duration: number) => void,
) {
  const { run, changeLabel: applyLabel, canArchive } = useMailActions(account, label, labels);
  const { capture } = useScreenAction();
  const handlers = useHandlers({
    act(action: MailAction, entries: MessageSummary[], done?: () => void) {
      const current = capture();
      function perform() {
        if (!current()) return;
        if (leavesList.has(action)) animate?.(180);
        void run(action, entries)
          .then((ok) => {
            if (ok && current()) done?.();
          })
          .catch(mailFailure);
      }
      if (action === "delete" || action === "discard")
        confirmDelete(entries.length, action === "discard", perform);
      else perform();
    },
    changeLabel(kind: LabelPicker, id: string, entries: MessageSummary[], done?: () => void) {
      const current = capture();
      if (!current()) return;
      void applyLabel(kind, id, entries)
        .then((ok) => {
          if (ok && current()) done?.();
        })
        .catch(mailFailure);
    },
  });
  return useMemo(() => ({ ...handlers, canArchive }), [handlers, canArchive]);
}

export type ListActions = ReturnType<typeof useListActions>;

export function swipeActions(
  theme: ReturnType<typeof useTheme>,
  label: string,
  actions: ListActions,
  message: MessageSummary,
): { leading?: SwipeAction; trailing: SwipeAction } {
  const { canRestore, destructive, destructiveTitle } = folderActions(label);
  return {
    leading: canRestore
      ? {
          title: "Move to Inbox",
          icon: "tray.and.arrow.down",
          tint: theme.colors.primary,
          onPerform: () => actions.act("restore", [message]),
        }
      : actions.canArchive(message)
        ? {
            title: "Archive",
            icon: "archivebox",
            tint: theme.scheme === "dark" ? "#5e5ce6" : "#5856d6",
            onPerform: () => actions.act("archive", [message]),
          }
        : undefined,
    trailing: {
      title: destructiveTitle,
      icon: "trash",
      tint: theme.colors.error,
      onPerform: () => actions.act(destructive, [message]),
    },
  };
}
