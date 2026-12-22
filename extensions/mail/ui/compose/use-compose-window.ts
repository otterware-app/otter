import { useEffect, type RefObject } from "react";
import { useHandlers } from "@otter/client/use-latest";
import { toast } from "@otter/ui/components/toast";
import { isOverlayOpen } from "@otter/otter-web/extension-kit/keybindings/targets";
import type { RichTextRef } from "@otter/otter-web/extension-kit/editor/rich-text";
import { registerUndo, forgetUndo, type UndoAction } from "../../client/undo.ts";
import type { ComposeMode } from "./workspace";

const UNDO_DISCARD_MS = 10_000;

export const isDocked = (mode: ComposeMode | undefined) =>
  mode === "floating" || mode === "expanded" || mode === "minimized";

export function useUndoableDiscard(
  mode: ComposeMode | undefined,
  handlers: { finishDiscard: () => void; restore: () => void; settle: () => void },
) {
  const actions = useHandlers(handlers);
  useEffect(() => {
    if (mode !== "discarding") return;
    let pending = true;
    const undo = () => {
      if (!pending) return;
      pending = false;
      actions.restore();
    };
    const entry: UndoAction = { kind: "callback", run: undo };
    registerUndo(entry);
    const id = toast.info("Draft discarded", {
      timeout: UNDO_DISCARD_MS,
      action: { label: "Undo", onClick: undo },
    });
    const timer = setTimeout(() => {
      if (!pending) return;
      pending = false;
      forgetUndo(entry);
      actions.finishDiscard();
    }, UNDO_DISCARD_MS);
    return () => {
      actions.settle();
      pending = false;
      clearTimeout(timer);
      forgetUndo(entry);
      toast.close(id);
    };
  }, [mode, actions]);
}

export function useFocusWhenDetached(
  mode: ComposeMode | undefined,
  editorRef: RefObject<RichTextRef | null>,
) {
  useEffect(() => {
    if (mode === "floating" || mode === "expanded") {
      const id = requestAnimationFrame(() => editorRef.current?.focus());
      return () => cancelAnimationFrame(id);
    }
  }, [mode, editorRef]);
}

function isForEditor(target: EventTarget | null, mode: ComposeMode | undefined) {
  if (!mode || !(target instanceof Element)) return true;
  const inComposeWindow = target.closest("[data-compose-window]") !== null;
  return inComposeWindow !== (mode === "attached");
}

function isUnclaimedEscape(event: KeyboardEvent) {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return false;
  if (isOverlayOpen()) return false;
  const claims = '[data-ac-open="true"], [data-keybinding-capture]';
  return !(event.target instanceof Element && event.target.closest(claims));
}

export function useCloseOnEscape(close: () => void, mode: ComposeMode | undefined) {
  useEffect(() => {
    if (mode === "minimized" || mode === "discarding") return;
    const down = (event: KeyboardEvent) => {
      if (!isForEditor(event.target, mode) || !isUnclaimedEscape(event)) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    window.addEventListener("keydown", down, true);
    return () => window.removeEventListener("keydown", down, true);
  }, [close, mode]);
}
