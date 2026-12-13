import { useEffect, useState } from "react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { IconButton } from "@otter/ui/components/button";
import { messageTime } from "@otter/client/agents/chat-time";
import { toast } from "@otter/ui/components/toast";
import { HintTooltip } from "@otter/ui/components/tooltip";

export function MessageTime({ at }: { at: number | undefined }) {
  if (!at) return null;
  return (
    <HintTooltip label={new Date(at).toLocaleString([], { dateStyle: "full", timeStyle: "short" })}>
      <span className="px-1 text-xs text-muted-foreground tabular-nums opacity-0 group-hover:opacity-100">
        {messageTime(at)}
      </span>
    </HintTooltip>
  );
}

export function CopyMessageButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <HintTooltip label={copied ? "Copied" : "Copy message"}>
      <IconButton
        label={copied ? "Copied" : "Copy message"}
        size="icon-xs"
        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
        onClick={() => {
          void navigator.clipboard.writeText(text).then(
            () => setCopied(true),
            () => toast.error("Couldn't copy message"),
          );
        }}
      >
        {copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
      </IconButton>
    </HintTooltip>
  );
}
