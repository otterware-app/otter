import { useLayoutEffect, useRef, useState } from "react";
import { toast } from "@otter/ui/components/toast";
import {
  useCreateLabel,
  useUpdateLabel,
  useDeleteLabel,
  useModifyThread,
  useMarkLabelRead,
} from "../../client/hooks.ts";
import type { MailLabel } from "../../client/types.ts";
import { isThreadDrag } from "../thread-drag";
import { beginUndoGroup } from "../../client/undo.ts";
import {
  shortcutLabelFor,
  useKeybindingsState,
} from "@otter/otter-web/extension-kit/keybindings/store";
import type { MailCapabilities } from "@otter/contracts";
import { isAssignableLabel } from "../../client/label-tree.ts";
import { labelMoveCommand } from "@otter/otter-web/extension-kit/keybindings/commands";
import { labelNoun } from "./label-sections";
import { deleteLabel, renameLabel } from "./label-changes";
import type { FolderSelection } from "./folders";
import { labelMove, threadChanges } from "./label-drag";

type LabelEdit =
  | { kind: "create"; value: string }
  | { kind: "rename"; label: MailLabel; value: string }
  | { kind: "color" | "delete" | "shortcut"; label: MailLabel };

export function useLabelActions(
  mailboxId: string,
  capabilities: MailCapabilities,
  labels: MailLabel[],
  selection: FolderSelection,
) {
  const createLabel = useCreateLabel();
  const updateLabel = useUpdateLabel();
  const removeLabel = useDeleteLabel();
  const markRead = useMarkLabelRead();
  const modifyThread = useModifyThread();
  const latest = useRef<FolderSelection | null>(null);
  useLayoutEffect(() => {
    latest.current = selection;
    return () => {
      latest.current = null;
    };
  }, [selection]);
  const { resolved } = useKeybindingsState();
  const [edit, setEdit] = useState<LabelEdit | null>(null);
  const close = () => setEdit((current) => (current === edit ? null : current));

  const create = (name: string) => {
    if (!name || createLabel.isPending) return;
    createLabel.mutate(
      { accountId: mailboxId, name },
      {
        onSuccess: () => {
          toast.success(`${labelNoun(capabilities)} "${name}" created`);
          close();
        },
        onError: () => toast.error("Failed to create label"),
      },
    );
  };

  const confirm = () => {
    if (!edit) return;
    if (edit.kind === "create") {
      create(edit.value.trim());
      return;
    }
    close();
    if (edit.kind === "rename") {
      void renameLabel(updateLabel.mutateAsync, mailboxId, edit.label, edit.value.trim(), "rename");
    } else if (edit.kind === "delete") {
      void deleteLabel(removeLabel.mutateAsync, mailboxId, edit.label.id, () => latest.current);
    }
  };

  const pickColor = (color: NonNullable<MailLabel["color"]>) => {
    if (edit?.kind !== "color") return;
    close();
    updateLabel.mutate(
      { accountId: mailboxId, labelId: edit.label.id, color },
      {
        onError: () => toast.error("Could not change the color"),
      },
    );
  };

  const drop = (data: DataTransfer, target: MailLabel | null, altKey: boolean) => {
    if (target && isThreadDrag(data)) {
      const changes = threadChanges(data, mailboxId, target, capabilities, altKey);
      if (!changes) return;
      if (!changes.length) {
        toast.error("Those conversations belong to another account");
        return;
      }
      beginUndoGroup(changes.length);
      for (const change of changes) modifyThread.mutate(change);
      return;
    }
    const move = labelMove(data, mailboxId, labels, target);
    if (!move) return;
    if ("error" in move) toast.error(move.error);
    else void renameLabel(updateLabel.mutateAsync, mailboxId, move.source, move.name, "move");
  };

  const target = edit && "label" in edit ? edit.label : null;
  const stale =
    target &&
    !labels.some(
      (label) => isAssignableLabel(label) && label.id === target.id && label.name === target.name,
    );
  if (stale) setEdit(null);

  return {
    menu: {
      capabilities,
      select: selection.onSelectLabel,
      edit: setEdit,
      markRead: (labelId: string) => markRead.mutate({ accountId: mailboxId, labelId }),
      shortcut: (name: string) => shortcutLabelFor(resolved, labelMoveCommand(name)),
    },
    dialog: {
      edit,
      setEdit,
      capabilities,
      creating: createLabel.isPending,
      close,
      confirm,
      pickColor,
    },
    drag: { mailboxId, capabilities, drop },
  };
}

export type LabelActions = ReturnType<typeof useLabelActions>;
