import { useEffect, useState } from "react";
import { CheckIcon, CornerUpRightIcon, ListPlusIcon } from "lucide-react";
import {
  alternateOf,
  runCompacting,
  submitLabel as submitLabelOf,
  submitMode as submitModeOf,
} from "../../client/composer.ts";
import { stopRun, useChats } from "../../client/chat-store.ts";
import { modKeyName, shortcutText } from "@otter/otter-web/extension-kit/keybindings/keys";
import { cn } from "@otter/ui/lib/utils";
import { Button } from "@otter/ui/components/button";
import { HintTooltip } from "@otter/ui/components/tooltip";
import type { FollowUpBehavior } from "../../client/chat-queue.ts";

export function SendButton({
  chatId,
  compact,
  editing,
  hasDraft,
  send,
  followUp,
}: {
  chatId: string;
  compact: boolean;
  editing: boolean;
  hasDraft: boolean;
  send: (alternate: boolean) => void;
  followUp: FollowUpBehavior;
}) {
  const busy = useChats((state) => Boolean(state.runs[chatId]));
  const compacting = useChats((s) => runCompacting(s, chatId));
  const [modHeld, setModHeld] = useState(false);
  useEffect(() => {
    const sync = (e: KeyboardEvent) => setModHeld(e.metaKey || e.ctrlKey);
    const clear = () => setModHeld(false);
    window.addEventListener("keydown", sync);
    window.addEventListener("keyup", sync);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("keydown", sync);
      window.removeEventListener("keyup", sync);
      window.removeEventListener("blur", clear);
    };
  }, []);
  const alternateAction = alternateOf(followUp);
  const submitMode = submitModeOf({
    running: busy,
    compacting,
    followUp,
    alternate: modHeld,
  });
  const submitLabel = submitLabelOf(submitMode, Boolean(editing));
  const submitTooltip =
    submitMode === "send" || editing
      ? submitLabel
      : compacting
        ? "Queue message. The agent can't take a steer while it compacts its context"
        : `Click to ${followUp}, ${modKeyName}-click or ${shortcutText("mod+enter")} to ${alternateAction}`;

  return busy && !hasDraft && !editing ? (
    <HintTooltip label="Interrupt">
      <Button
        variant="destructive"
        size={compact ? "icon-sm" : "icon"}
        onClick={() => stopRun(chatId)}
        aria-label="Stop generation"
        className="rounded-pill bg-destructive/90 shadow-xs shadow-destructive/24 inset-shadow-2xs inset-shadow-white/16 transition-transform duration-150 hover:scale-105 hover:bg-destructive active:shadow-none active:inset-shadow-black/8 margin:inset-shadow-none margin:shadow-none"
      >
        <svg
          width="12"
          height="12"
          viewBox="0 0 12 12"
          fill="currentColor"
          aria-hidden
          className="size-3"
        >
          <rect x="2" y="2" width="8" height="8" rx="1.5" />
        </svg>
      </Button>
    </HintTooltip>
  ) : (
    <HintTooltip label={submitTooltip}>
      <Button
        variant="primary"
        size={compact ? "icon-sm" : "icon"}
        onClick={(e) => send(e.metaKey || e.ctrlKey)}
        disabled={!hasDraft}
        aria-label={submitLabel}
        className={cn(
          "isolate overflow-hidden rounded-pill shadow-xs transition-transform duration-150 enabled:shadow-primary/24 enabled:inset-shadow-2xs enabled:inset-shadow-white/16 hover:scale-105 hover:bg-primary/90 active:shadow-none active:inset-shadow-black/8 disabled:opacity-30 disabled:shadow-none margin:inset-shadow-none margin:shadow-none",
          compact &&
            "disabled:bg-foreground/10 disabled:text-muted-foreground disabled:opacity-100 data-disabled:opacity-100",
        )}
      >
        {editing ? (
          <CheckIcon className="size-4" aria-hidden />
        ) : submitMode === "queue" ? (
          <ListPlusIcon className="size-4" aria-hidden />
        ) : submitMode === "steer" ? (
          <CornerUpRightIcon className="size-4" aria-hidden />
        ) : (
          <svg
            width="14"
            height="14"
            viewBox="0 0 14 14"
            fill="none"
            aria-hidden
            className="size-3.5"
          >
            <path
              d="M7 11.5V2.5M7 2.5L3 6.5M7 2.5L11 6.5"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}
      </Button>
    </HintTooltip>
  );
}
