import { useHandlers } from "@otter/client/use-latest";
import {
  useModifyMessage,
  useModifyThread,
  useTrashMessage,
  useTrashThread,
  useUntrashMessage,
  useUntrashThread,
  useDiscardThreadDrafts,
  useDeleteThreadsForever,
} from "@otter/client/mail/hooks";
import { labelEdit, type LabelAction, type MailTarget } from "./triage";

export function useTriage() {
  const modifyMessage = useModifyMessage();
  const modifyThread = useModifyThread();
  const trashMessage = useTrashMessage();
  const trashThread = useTrashThread();
  const untrashMessage = useUntrashMessage();
  const untrashThread = useUntrashThread();
  const discardDrafts = useDiscardThreadDrafts();
  const deleteForever = useDeleteThreadsForever();

  return useHandlers({
    change(target: MailTarget, action: LabelAction) {
      const edit = labelEdit(target, action);
      if ("threadId" in edit) modifyThread.mutate(edit);
      else modifyMessage.mutate(edit);
    },
    trash({ accountId, threadId, messageId, from }: MailTarget, discard = false) {
      if (!threadId) trashMessage.mutate({ accountId, messageId });
      else if (discard) discardDrafts.mutate({ accountId, threadId });
      else trashThread.mutate({ accountId, threadId, from });
    },
    restore({ accountId, threadId, messageId }: MailTarget) {
      if (threadId) untrashThread.mutate({ accountId, threadId });
      else untrashMessage.mutate({ accountId, messageId });
    },
    modifyThread: modifyThread.mutate,
    deleteForever: deleteForever.mutate,
  });
}

export type Triage = ReturnType<typeof useTriage>;
