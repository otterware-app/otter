import { ListFilterIcon } from "lucide-react";
import type { ScheduledTask } from "@otter/contracts/scheduled";
import { AgentAvatar } from "../agent-providers";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { IconButton } from "@otter/ui/components/button";
import {
  TASK_STATUSES,
  isFiltering,
  taskAgents,
  useAgentName,
  type TaskFilter,
} from "@otter/client/agents/agent-scheduled";

export function TaskFilterMenu({
  tasks,
  value,
  onChange,
}: {
  tasks: ScheduledTask[];
  value: TaskFilter;
  onChange: (filter: TaskFilter) => void;
}) {
  const agentName = useAgentName();
  const filtering = isFiltering(value);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<IconButton label="Filter tasks" active={filtering} />}>
        <ListFilterIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Agent</DropdownMenuLabel>
        <DropdownMenuCheckboxItem
          checked={value.agent === null}
          onCheckedChange={() => onChange({ ...value, agent: null })}
        >
          All agents
        </DropdownMenuCheckboxItem>
        {taskAgents(tasks).map(([key, { task, count }]) => (
          <DropdownMenuCheckboxItem
            key={key}
            checked={value.agent === key}
            onCheckedChange={() => onChange({ ...value, agent: key })}
          >
            <span className="flex min-w-0 items-center gap-2">
              <AgentAvatar id={task.provider} agent={task.agent} className="size-4" />
              <span className="min-w-0 flex-1 truncate">
                {agentName(task.provider, task.agent)}
              </span>
              <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
            </span>
          </DropdownMenuCheckboxItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Status</DropdownMenuLabel>
        {TASK_STATUSES.map((status) => (
          <DropdownMenuCheckboxItem
            key={status.value}
            checked={value.status === status.value}
            onCheckedChange={() => onChange({ ...value, status: status.value })}
          >
            {status.label}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
