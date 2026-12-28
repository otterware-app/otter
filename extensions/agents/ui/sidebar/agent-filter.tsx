import { FolderSearchIcon, ListFilterIcon } from "lucide-react";
import { AgentAvatar } from "../agent-providers";
import { chatAgents } from "../../client/chat-list.ts";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { IconButton } from "@otter/ui/components/button";
import type { AgentName } from "./use-sidebar-chats";

export function AgentFilter({
  agents,
  filter,
  pickAgent,
  agentName,
  onFindSessions,
}: {
  agents: ReturnType<typeof chatAgents>;
  filter: string | null;
  pickAgent: (filter: string | null) => void;
  agentName: AgentName;
  onFindSessions: () => void;
}) {
  const selected = filter ? agents.get(filter) : null;
  return (
    <DropdownMenu>
      <HintTooltip
        label={
          selected
            ? `Showing ${agentName(selected.id, selected.agent)}'s chats`
            : "Filter chats by agent"
        }
        side="bottom"
      >
        <DropdownMenuTrigger
          render={
            <IconButton
              label="Filter chats by agent"
              size="icon"
              className="hover:bg-sidebar-row-hover data-popup-open:bg-sidebar-row-hover"
            />
          }
        >
          {selected ? (
            <AgentAvatar id={selected.id} agent={selected.agent} className="size-4" />
          ) : (
            <ListFilterIcon />
          )}
        </DropdownMenuTrigger>
      </HintTooltip>
      <DropdownMenuContent>
        <DropdownMenuItem onClick={() => pickAgent(null)}>All agents</DropdownMenuItem>
        {agents.size > 0 ? <DropdownMenuSeparator /> : null}
        {[...agents]
          .sort((a, b) => b[1].count - a[1].count)
          .map(([key, { id, agent, count }]) => (
            <DropdownMenuItem
              key={key}
              icon={<AgentAvatar id={id} agent={agent} className="size-4" />}
              accelerator={String(count)}
              onClick={() => pickAgent(key)}
            >
              {agentName(id, agent)}
            </DropdownMenuItem>
          ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem icon={<FolderSearchIcon />} onClick={onFindSessions}>
          Find on your agents…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
