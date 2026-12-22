import { useHotkeyRecorder } from "@tanstack/react-hotkeys";
import { Button } from "@otter/ui/components/button";
import { toast } from "@otter/ui/components/toast";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";
import { TriangleAlertIcon } from "lucide-react";
import { useEffect } from "react";
import { platform, shortcutText } from "../keybindings/keys";
import { upsertKeybinding, type Keybinding } from "../keybindings/store";

const SECOND_KEY_MS = 800;

/** Shows a shortcut and, clicked, records another: one press, or one key then another. */
export function KeyControl({
  value,
  autoRecord = false,
  onChange,
  onClear,
  onCancel,
}: {
  value: string;
  autoRecord?: boolean;
  onChange: (key: string) => void;
  /** Backspace or Delete, pressed first. */
  onClear?: () => void;
  onCancel?: () => void;
}) {
  const { isRecording, steps, startRecording, cancelRecording } = useHotkeyRecorder({
    maxSteps: 2,
    idleTimeoutMs: SECOND_KEY_MS,
    commitKeys: "none",
    platform,
    onRecord: (hotkey) => onChange([hotkey].flat().join(" ")),
    onClear,
    onCancel,
  });
  useEffect(() => {
    if (autoRecord) startRecording();
  }, [autoRecord, startRecording]);

  return (
    <Button
      variant="ghost"
      size="sm"
      data-own-escape={isRecording ? "" : undefined}
      aria-label={value ? `Change shortcut ${shortcutText(value)}` : "Record shortcut"}
      onClick={isRecording ? cancelRecording : startRecording}
      onBlur={isRecording ? cancelRecording : undefined}
      className={cn(
        "rounded-pill text-body",
        isRecording && "ring-2 ring-focus-ring",
        !value && "text-muted-foreground",
      )}
    >
      {isRecording
        ? steps.length
          ? `${shortcutText(steps.join(" "))} …`
          : "Press shortcut"
        : value
          ? shortcutText(value)
          : "Record shortcut"}
    </Button>
  );
}

export function WarningIcon({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <HintTooltip label={message}>
      <span
        tabIndex={0}
        aria-label={message}
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-warning-foreground outline-none hover:bg-warning/10 focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        <TriangleAlertIcon className="size-3.5" />
      </span>
    </HintTooltip>
  );
}

export const saveKeybinding = (rule: Keybinding, replace?: Keybinding) =>
  upsertKeybinding(rule, replace).catch((error) => {
    toast.error(`Couldn't save the shortcut: ${String(error)}`);
  });
