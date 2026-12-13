import { type ReactNode } from "react";
import { CalendarClockIcon, CircleAlertIcon, PlusIcon, RotateCwIcon } from "lucide-react";
import type { ScheduledTask } from "@otter/contracts/scheduled";
import { AgentAvatar } from "../agent-providers";
import { readableError } from "@otter/client/errors";
import { Button } from "@otter/ui/components/button";
import {
  keyOf,
  scheduledEmpty,
  taskSections,
  useAgentName,
  useScheduledTasks,
} from "@otter/client/agents/agent-scheduled";
import { TaskRow } from "./task-row";

export function TaskList({
  query,
  sections,
  selectedKey,
  now,
  onOpen,
  onCreate,
  onClearFilter,
}: {
  query: ReturnType<typeof useScheduledTasks>;
  sections: ReturnType<typeof taskSections>;
  selectedKey: string | null;
  now: number;
  onOpen: (key: string) => void;
  onCreate?: () => void;
  onClearFilter: () => void;
}) {
  const agentName = useAgentName();
  const agents = query.data ?? [];
  const { attention, active, paused, ordered } = sections;
  const empty = scheduledEmpty(query, agents, ordered);
  const row = (task: ScheduledTask) => (
    <TaskRow
      key={keyOf(task)}
      task={task}
      now={now}
      selected={keyOf(task) === selectedKey}
      onOpen={() => onOpen(keyOf(task))}
    />
  );
  return (
    <div className="flex flex-col gap-4 px-2 pt-2 pb-16">
      {agents
        .filter((a) => a.error || a.readOnly)
        .map((a) => (
          <AgentProblem
            key={a.provider}
            name={agentName(a.provider)}
            provider={a.provider}
            message={a.error ?? a.readOnly!}
            onRetry={a.error ? () => void query.refetch() : undefined}
          />
        ))}
      {empty === "loading" ? (
        <p className="py-10 text-center text-sm text-muted-foreground">Loading…</p>
      ) : empty === "error" ? (
        <AgentProblem
          name="Agents"
          message={readableError(query.error)}
          onRetry={() => void query.refetch()}
        />
      ) : empty === "no-agents" ? (
        <EmptyTasks
          title="No agent here runs tasks on a schedule"
          body="Connect OpenClaw, Hermes or varys in Settings, and the tasks they run on their own show up here."
        />
      ) : empty === "nothing" ? (
        <EmptyTasks
          title="Nothing scheduled yet"
          body="Ask an agent to do something every morning, or make a task here."
          action={
            onCreate ? (
              <Button size="sm" onClick={onCreate}>
                <PlusIcon />
                New task
              </Button>
            ) : null
          }
        />
      ) : empty === "no-match" ? (
        <EmptyTasks
          title="No tasks match"
          body="Nothing scheduled fits this filter."
          action={
            <Button size="sm" onClick={onClearFilter}>
              Show all
            </Button>
          }
        />
      ) : (
        <>
          {attention.length > 0 ? (
            <TaskSection title="Needs attention" count={attention.length}>
              {attention.map(row)}
            </TaskSection>
          ) : null}
          {active.length > 0 ? (
            <TaskSection title="Active" count={active.length}>
              {active.map(row)}
            </TaskSection>
          ) : null}
          {paused.length > 0 ? (
            <TaskSection title="Paused" count={paused.length}>
              {paused.map(row)}
            </TaskSection>
          ) : null}
        </>
      )}
    </div>
  );
}

export function EmptyTasks({
  title,
  body,
  action,
}: {
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 py-16 text-center">
      <CalendarClockIcon aria-hidden className="size-6 text-muted-foreground" />
      <p className="text-sm font-medium text-foreground">{title}</p>
      <p className="max-w-sm text-sm text-muted-foreground">{body}</p>
      {action ? <div className="pt-2">{action}</div> : null}
    </div>
  );
}

function AgentProblem({
  name,
  provider,
  message,
  onRetry,
}: {
  name: string;
  provider?: string;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="status"
      className="flex items-start gap-3 rounded-xl border border-border/70 bg-surface-raised/50 px-3.5 py-3"
    >
      {provider ? (
        <AgentAvatar id={provider} className="mt-0.5 size-4" />
      ) : (
        <CircleAlertIcon aria-hidden className="mt-0.5 size-4 text-warning-foreground" />
      )}
      <div className="min-w-0 flex-1 text-sm">
        <span className="font-medium text-foreground">{name}</span>{" "}
        <span className="text-muted-foreground">{message}</span>
      </div>
      {onRetry ? (
        <Button size="xs" variant="ghost" onClick={onRetry}>
          <RotateCwIcon />
          Retry
        </Button>
      ) : null}
    </div>
  );
}

function TaskSection({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col">
      <h2 className="flex h-8 items-center gap-2 px-3 text-xs font-medium text-muted-foreground">
        <span>{title}</span>
        <span className="font-normal tabular-nums">{count}</span>
      </h2>
      <div className="flex flex-col">{children}</div>
    </section>
  );
}
