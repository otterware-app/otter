import { useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ipc, listen } from "@otter/client/bridge";
import { useRunMailAction } from "../client/hooks.ts";
import { cachedPrincipal, principalFor } from "../client/mailbox-cache.ts";
import { queryKeys } from "../client/query-keys.ts";
import type { MailAccount } from "../client/types.ts";
import {
  onUndoableAction,
  registerRedo,
  takeRedo,
  takeUndo,
  type UndoAction,
} from "../client/undo.ts";
import { useHandlers } from "@otter/client/use-latest";
import { toast, type ToastId } from "@otter/ui/components/toast";
import {
  isCommandActive,
  useCommandHandlers,
} from "@otter/otter-web/extension-kit/keybindings/dispatch";
import { isEditable } from "@otter/otter-web/extension-kit/keybindings/targets";

export function UndoCommands() {
  const client = useQueryClient();
  const runAction = useRunMailAction();
  const toasts = useRef(new Map<UndoAction, ToastId>());

  const commands = useHandlers({
    undo(requested?: UndoAction) {
      const action = takeUndo(requested);
      if (!action) {
        if (requested) {
          toasts.current.delete(requested);
          toast.info("That can no longer be undone");
        }
        return false;
      }
      const id = toasts.current.get(action);
      if (id !== undefined) toast.close(id);
      toasts.current.delete(action);
      const accounts = client.getQueryData<MailAccount[]>(queryKeys.accounts());
      runAction(action, true).then(
        () => {
          registerRedo(action, (id) => principalFor(accounts, id) === cachedPrincipal(client, id));
          if (action.kind !== "callback") toast.success("Undone");
        },
        () => toast.error("Could not undo"),
      );
      return true;
    },
    redo() {
      const action = takeRedo();
      if (!action) return false;
      runAction(action, false).catch(() => toast.error("Could not redo"));
      return true;
    },
  });
  useCommandHandlers({
    "mail.undo": () => commands.undo(),
    "mail.redo": commands.redo,
  });

  useEffect(() => {
    const onEdit = (native: "edit:nativeUndo" | "edit:nativeRedo", run: () => void) => () => {
      if (isEditable(document.activeElement)) void ipc(native);
      else if (isCommandActive("mail.undo")) run();
    };
    const offUndo = listen("edit:undo", onEdit("edit:nativeUndo", commands.undo));
    const offRedo = listen("edit:redo", onEdit("edit:nativeRedo", commands.redo));
    const active = toasts.current;
    const offAction = onUndoableAction((title, action) => {
      const id = toast.success(title, {
        action: {
          label: "Undo",
          onClick: () => {
            commands.undo(action);
          },
        },
        onRemove: () => active.delete(action),
      });
      active.set(action, id);
    });
    return () => {
      offUndo();
      offRedo();
      offAction();
      for (const id of active.values()) toast.close(id);
      active.clear();
    };
  }, [commands]);
  return null;
}
