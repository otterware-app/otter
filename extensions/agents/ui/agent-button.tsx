import { Button } from "@otter/ui/components/button";
import { AgentIcon } from "@otter/otter-web/extension-kit/shell/agent-icon";

import { isBlank, useChats } from "../client/chat-store.ts";
import { useChatStatus, type ChatStatus } from "../client/chat-list.ts";
import { ShortcutText } from "@otter/otter-web/extension-kit/keybindings/store";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";

const STATUS_DOT: Record<ChatStatus, string> = {
  approval: "bg-warning-foreground",
  input: "bg-question-foreground",
  working: "animate-pulse bg-info-foreground",
  failed: "bg-destructive-foreground",
  background: "bg-info-foreground",
  done: "bg-success-foreground",
};

export function StatusDot({
  status,
  className,
}: {
  status: ChatStatus | null;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        status ? STATUS_DOT[status] : "bg-muted-foreground/70",
        className,
      )}
    />
  );
}

export function AgentButton({
  open,
  onToggle,
  className,
}: {
  open: boolean;
  onToggle: () => void;
  className: string;
}) {
  const thread = useChats((s) => {
    const active = s.conversations.find((c) => c.id === s.activeId);
    const shelved = active && (active.settledAt != null || (active.snoozedUntil ?? 0) > Date.now());
    return active && !isBlank(active) && !shelved ? active : null;
  });
  const status = useChatStatus(thread?.id ?? "");
  return (
    <HintTooltip
      label={open ? "Hide agent" : "Show agent"}
      hint={<ShortcutText command="agent.toggle" />}
      side="bottom"
    >
      <Button
        size="sm"
        variant="ghost-muted"
        aria-pressed={open}
        data-tour="chats"
        onClick={onToggle}
        className={cn("w-(--workspace-agent-width) font-medium", className)}
      >
        <AgentIcon selected={open} className="size-4" />
        Agent
        {thread && !open ? (
          <StatusDot
            status={status}
            className="absolute top-0 right-0 ring-2 ring-sidebar-surface"
          />
        ) : null}
      </Button>
    </HintTooltip>
  );
}
