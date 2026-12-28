import type { ReactNode } from "react";
import { CircleAlertIcon } from "lucide-react";
import type { AgentScheduledTasks } from "@otter/contracts/scheduled";
import { Button } from "@otter/ui/components/button";
import {
  enableTask,
  keyOf,
  runTaskNow,
  useAgentName,
  useTaskAction,
} from "../../client/agent-scheduled.ts";
import { taskProblems, type TaskProblem } from "../../client/scheduled-overview.ts";

/** What the user has to see to, over the list: tasks that broke, by cause, and agents out of reach. */
export function NeedsYou({
  agents,
  onOpen,
  onRetry,
}: {
  agents: AgentScheduledTasks[];
  onOpen: (key: string) => void;
  onRetry: () => void;
}) {
  const agentName = useAgentName();
  const problems = taskProblems(
    agents.flatMap((agent) => (agent.error ? [] : agent.tasks)),
    agentName,
  );
  const unreachable = agents.filter((agent) => agent.error);
  if (problems.length + unreachable.length === 0) return null;
  return (
    <section aria-label="Needs you" className="mb-1 rounded-xl bg-warning/8 py-1">
      {problems.map((problem) => (
        <TaskProblemLine
          key={keyOf(problem.tasks[0])}
          problem={problem}
          locked={agents.some((a) => a.provider === problem.tasks[0].provider && a.readOnly)}
          onOpen={() => onOpen(keyOf(problem.tasks[0]))}
        />
      ))}
      {unreachable.map((agent) => (
        <Line
          key={agent.provider}
          title={`${agentName(agent.provider)} can't be reached`}
          detail={
            agent.tasks.length > 0
              ? `${agent.error} Its tasks show what they last said.`
              : agent.error!
          }
        >
          <Button size="xs" variant="ghost" onClick={onRetry}>
            Try again
          </Button>
        </Line>
      ))}
    </section>
  );
}

function TaskProblemLine({
  problem: { title, detail, tasks },
  locked,
  onOpen,
}: {
  problem: TaskProblem;
  locked: boolean;
  onOpen: () => void;
}) {
  const action = useTaskAction();
  const paused = Boolean(tasks[0].autoPaused);
  return (
    <Line title={title} detail={detail} onOpen={onOpen}>
      {locked ? null : (
        <Button
          size="xs"
          variant="ghost"
          disabled={action.isPending || tasks.every((task) => task.running)}
          onClick={() => {
            for (const task of tasks)
              action.mutate(paused ? enableTask(task, true) : runTaskNow(task));
          }}
        >
          {paused ? "Turn on" : "Run again"}
        </Button>
      )}
    </Line>
  );
}

function Line({
  title,
  detail,
  onOpen,
  children,
}: {
  title: string;
  detail: string;
  onOpen?: () => void;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-8 items-center gap-2 ps-6 pe-2 text-body">
      <CircleAlertIcon aria-hidden className="size-4 shrink-0 text-warning-foreground" />
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 py-1">
        {onOpen ? (
          <button
            type="button"
            onClick={onOpen}
            className="cursor-pointer rounded-sm text-left font-medium text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus-ring"
          >
            {title}
          </button>
        ) : (
          <span className="font-medium text-foreground">{title}</span>
        )}
        <span title={detail} className="min-w-0 truncate text-muted-foreground">
          {detail}
        </span>
      </div>
      {children}
    </div>
  );
}
