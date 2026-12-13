import { SquarePenIcon, XIcon } from "lucide-react";
import { AgentAvatar } from "../agent-providers";
import { draftPreview } from "@otter/client/agents/chat-list";
import { discardDraft, type Conversation } from "@otter/client/agents/chat-store";
import { cn } from "@otter/ui/lib/utils";
import { openClawAgentId } from "@otter/client/agents/agent-providers";
import type { AgentName } from "./use-sidebar-chats";
import { ROW_ACTION } from "./row-actions";

export const DRAFT_SURFACE = "bg-warning/4 hover:bg-warning/8";
export const DRAFT_PEN = "size-3 shrink-0 text-warning-foreground";

export function DraftRow({
  chat: c,
  selected,
  draft,
  agentName,
  onSelect,
}: {
  chat: Conversation;
  selected: boolean;
  draft: string;
  agentName: AgentName;
  onSelect: (id: string) => void;
}) {
  const preview = draftPreview(draft);
  const agent = openClawAgentId(c.sessionId);
  return (
    <li className="list-none py-0.5">
      <div
        className={cn(
          "group/row relative rounded-lg select-none has-focus-visible:ring-2 has-focus-visible:ring-focus-ring",
          selected ? "bg-sidebar-row-selected" : DRAFT_SURFACE,
        )}
      >
        <button
          type="button"
          onClick={() => onSelect(c.id)}
          aria-current={selected ? "page" : undefined}
          aria-label={`Unsent draft: ${preview}`}
          className="flex w-full min-w-0 cursor-pointer flex-col px-(--sidebar-row-content-inset) py-(--sidebar-content-inset) text-left outline-none"
        >
          <span className="flex h-5 min-w-0 items-center gap-1.5 pe-6">
            <SquarePenIcon aria-hidden className={DRAFT_PEN} />
            <AgentAvatar id={c.provider} agent={agent} className="size-4 shrink-0" />
            <span className="truncate text-xs text-secondary-label">
              {agentName(c.provider, agent)}
            </span>
          </span>
          <span className="mt-1 truncate text-sm font-medium text-sidebar-foreground/90">
            {preview}
          </span>
        </button>
        <button
          type="button"
          aria-label="Discard draft"
          title="Discard draft"
          onClick={() => discardDraft(c.id)}
          className={cn(
            ROW_ACTION,
            "absolute end-1.5 top-1.5 hidden group-hover/row:flex focus-visible:flex",
          )}
        >
          <XIcon className="size-3.5" />
        </button>
      </div>
    </li>
  );
}
