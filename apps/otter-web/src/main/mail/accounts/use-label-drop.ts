import { useState, type DragEvent } from "react";
import type { MailLabel } from "@otter/client/mail/types";
import { dropEffect } from "./label-drag";
import type { LabelActions } from "./use-label-actions";

export function useLabelDrop(drag: LabelActions["drag"], target: MailLabel | null) {
  const [active, setActive] = useState(false);

  const accept = (event: DragEvent) => {
    const effect = dropEffect(event.dataTransfer, target, drag.capabilities, event.altKey);
    if (!effect) return false;
    event.preventDefault();
    event.dataTransfer.dropEffect = effect;
    return true;
  };

  return {
    active,
    onDragOver: (event: DragEvent) => setActive(accept(event)),
    onDragLeave: () => setActive(false),
    onDrop: (event: DragEvent) => {
      setActive(false);
      if (accept(event)) drag.drop(event.dataTransfer, target, event.altKey);
    },
  };
}
