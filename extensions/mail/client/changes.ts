import { useMutation, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { isFolderLabel, landLabelChange } from "@otter/contracts";
import { useCallback } from "react";
import { host } from "@otter/client/host";
import { mailApi, type ListMessagesResult } from "./api.ts";
import { type MailLabel, type MessageSummary } from "./types.ts";
import {
  beginUndoGroup,
  quietParams,
  registerUndo,
  clearUndo,
  isPureMarkRead,
  isQuiet,
  type ActionSummary,
  forgetUndo,
  type UndoAction,
} from "./undo.ts";
import { summarizeLabelChange } from "./action-summary.ts";
import { describeWriteError } from "./notices.ts";
import { invalidateMailCaches, queryKeys } from "./query-keys.ts";
import {
  type ChangeTarget,
  removeMessagesFromInfiniteData,
  archiveFolderOf,
  previewChange,
  refreshAfterChange,
} from "./optimistic-changes.ts";

export function usePruneThreadRows() {
  const qc = useQueryClient();
  return (accountId: string, threadId: string) => {
    const inThread = (m: MessageSummary) =>
      (m.threadId || m.id) === threadId && (m.accountId ?? accountId) === accountId;
    const prune = (old: InfiniteData<ListMessagesResult> | undefined) =>
      removeMessagesFromInfiniteData(old, inThread);
    for (const [key] of qc.getQueriesData({ queryKey: ["gmail:messages", accountId] })) {
      qc.setQueryData(key, prune);
    }
    for (const [key] of qc.getQueriesData({ queryKey: ["gmail:combinedMessages"] })) {
      qc.setQueryData(key, prune);
    }
  };
}

/** Where a conversation's mail moved from `from` lands: its undo moves it back from there. */
function landedIn(from: string | undefined, add: string[], remove: string[]): string | undefined {
  if (!from) return undefined;
  const landed = landLabelChange([from], add, remove, { archiveFolder: true });
  return [...landed.add, from].filter((id) => !landed.remove.includes(id)).find(isFolderLabel);
}

function labelChangeSummary(
  qc: ReturnType<typeof useQueryClient>,
  params: { accountId: string; addLabelIds?: string[]; removeLabelIds?: string[] },
  noun: ActionSummary["noun"],
): ActionSummary | undefined {
  const labels = qc.getQueryData<MailLabel[]>(queryKeys.labels(params.accountId)) ?? [];
  const nameOf = (id: string) => labels.find((l) => l.id === id && l.type === "user")?.name;
  return summarizeLabelChange(
    params.addLabelIds ?? [],
    params.removeLabelIds ?? [],
    noun,
    nameOf,
    archiveFolderOf(qc, params.accountId),
  );
}

/** Delete in Drafts: the conversation's drafts go, and the mail they answer stays. */
export function useDiscardThreadDrafts() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ accountId, threadId }: { accountId: string; threadId: string }) => {
      return mailApi.discardThreadDrafts(accountId, threadId);
    },
    onMutate: ({ accountId, threadId }) => {
      const inThread = (m: MessageSummary) =>
        (m.threadId || m.id) === threadId && (m.accountId ?? accountId) === accountId;
      qc.setQueriesData(
        { queryKey: queryKeys.messages(accountId, "DRAFT") },
        (old: InfiniteData<ListMessagesResult> | undefined) =>
          removeMessagesFromInfiniteData(old, inThread),
      );
    },
    onError: (err) => host().notice({ tone: "error", title: describeWriteError(err) }),
    onSettled: () => invalidateMailCaches(qc),
  });
}

export function useMarkLabelRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ accountId, labelId }: { accountId: string; labelId: string }) => {
      return (await mailApi.markLabelRead(accountId, labelId)).count;
    },
    onSuccess: (count) => {
      if (count === 0) host().notice({ tone: "success", title: "Everything here is already read" });
    },
    onSettled: () => invalidateMailCaches(qc),
    onError: (err) =>
      host().notice({ tone: "error", title: `Couldn't mark it read: ${describeWriteError(err)}` }),
  });
}

export function useEmptyFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      accountId,
      labelId,
    }: {
      accountId: string;
      labelId: "SPAM" | "TRASH";
    }) => {
      return (await mailApi.emptyFolder(accountId, labelId)).deleted;
    },
    onSuccess: (deleted, { labelId }) => {
      clearUndo();
      invalidateMailCaches(qc);
      const where = labelId === "SPAM" ? "Junk" : "Trash";
      host().notice({
        tone: "success",
        title:
          deleted === 0
            ? `${where} was already empty`
            : `Deleted ${deleted.toLocaleString()} message${deleted === 1 ? "" : "s"} from ${where}`,
      });
    },
    onError: (err) =>
      host().notice({ tone: "error", title: `Couldn't empty it: ${describeWriteError(err)}` }),
  });
}

type Change = Parameters<typeof previewChange>[1];

function useMailChange<P extends ChangeTarget, Result>(
  action: Change["action"],
  send: (params: P) => Promise<Result>,
  undo?: (params: P) => UndoAction,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: send,
    onMutate: (params: P) => {
      let inverse: UndoAction | undefined;
      const markRead =
        "messageId" in params || "threadId" in params
          ? isPureMarkRead(params.addLabelIds, params.removeLabelIds)
          : false;
      const noun = "messageId" in params ? "message" : "conversation";
      if (undo && !isQuiet(params) && (action !== "labels" || !markRead)) {
        inverse = undo(params);
        registerUndo(
          inverse,
          action === "labels"
            ? labelChangeSummary(qc, params, noun)
            : { kind: "trash", verb: "Moved", suffix: " to Trash", noun },
        );
      }
      const rollback = previewChange(qc, { ...params, action });
      return () => {
        if (inverse) forgetUndo(inverse);
        rollback();
      };
    },
    onError: (err, _params, rollback) => {
      rollback?.();
      host().notice({ tone: "error", title: describeWriteError(err) });
    },
    onSuccess: (_data, params) => {
      const labels =
        "threadId" in params
          ? [...(params.addLabelIds ?? []), ...(params.removeLabelIds ?? [])]
          : [];
      const flagsOnly =
        action === "labels" &&
        "threadId" in params &&
        labels.length > 0 &&
        labels.every((id) => id === "UNREAD" || id === "STARRED");
      refreshAfterChange(qc, params.accountId, flagsOnly);
    },
  });
}

export function useModifyMessage() {
  return useMailChange(
    "labels",
    mailApi.modifyMessage,
    ({ messageId, accountId, addLabelIds = [], removeLabelIds = [] }) => ({
      kind: "modifyMessage",
      params: { messageId, accountId, addLabelIds: removeLabelIds, removeLabelIds: addLabelIds },
    }),
  );
}

export function useModifyThread() {
  return useMailChange(
    "labels",
    mailApi.modifyThread,
    ({ threadId, accountId, addLabelIds = [], removeLabelIds = [], from }) => ({
      kind: "modifyThread",
      params: {
        threadId,
        accountId,
        addLabelIds: removeLabelIds,
        removeLabelIds: addLabelIds,
        from: landedIn(from, addLabelIds, removeLabelIds),
      },
    }),
  );
}

export function useTrashMessage() {
  return useMailChange(
    "trash",
    ({ accountId, messageId }: { accountId: string; messageId: string }) =>
      mailApi.trashMessage(accountId, messageId),
    ({ accountId, messageId }) => ({ kind: "untrashMessage", params: { accountId, messageId } }),
  );
}

export function useTrashThread() {
  return useMailChange(
    "trash",
    ({ accountId, threadId, from }: { accountId: string; threadId: string; from?: string }) =>
      mailApi.trashThread(accountId, threadId, from),
    ({ accountId, threadId }) => ({ kind: "untrashThread", params: { accountId, threadId } }),
  );
}

export function useDeleteThreadsForever() {
  return useMailChange(
    "delete",
    ({ accountId, threadIds }: { accountId: string; threadIds: string[] }) =>
      mailApi.deleteThreadsForever(accountId, threadIds),
  );
}

export function useUntrashThread() {
  return useMailChange(
    "restore",
    ({ accountId, threadId }: { accountId: string; threadId: string }) =>
      mailApi.untrashThread(accountId, threadId),
  );
}

export function useUntrashMessage() {
  return useMailChange(
    "restore",
    ({ accountId, messageId }: { accountId: string; messageId: string }) =>
      mailApi.untrashMessage(accountId, messageId),
  );
}

export function useRunMailAction() {
  const { mutateAsync: modifyMessage } = useModifyMessage();
  const { mutateAsync: modifyThread } = useModifyThread();
  const { mutateAsync: untrashThread } = useUntrashThread();
  const { mutateAsync: untrashMessage } = useUntrashMessage();
  const { mutateAsync: trashThread } = useTrashThread();
  const { mutateAsync: trashMessage } = useTrashMessage();

  return useCallback(
    async function run(action: UndoAction, quiet: boolean): Promise<void> {
      const params = <T extends object>(p: T) => (quiet ? quietParams(p) : p);
      switch (action.kind) {
        case "modifyMessage":
          await modifyMessage(params(action.params));
          return;
        case "modifyThread":
          await modifyThread(params(action.params));
          return;
        case "untrashThread":
          await untrashThread(params(action.params));
          return;
        case "untrashMessage":
          await untrashMessage(params(action.params));
          return;
        case "trashThread":
          await trashThread(params(action.params));
          return;
        case "trashMessage":
          await trashMessage(params(action.params));
          return;
        case "callback":
          action.run();
          return;
        case "batch":
          if (!quiet) beginUndoGroup(action.actions.length);
          await Promise.all(action.actions.map((entry) => run(entry, quiet)));
      }
    },
    [modifyMessage, modifyThread, untrashMessage, untrashThread, trashMessage, trashThread],
  );
}
