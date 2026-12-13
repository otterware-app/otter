import { useState } from "react";
import { ChevronRightIcon, CircleAlertIcon, CircleCheckIcon, CircleMinusIcon } from "lucide-react";
import type { AgentScheduledTasks, ScheduledTask, TaskRun } from "@otter/contracts/scheduled";
import { readableError } from "@otter/client/errors";
import { ChatMarkdown } from "@otter/otter-web/extension-kit/shell/markdown";
import { agoText } from "@otter/client/relative-time";
import { Button } from "@otter/ui/components/button";
import { cn } from "@otter/ui/lib/utils";
import {
  runDelivery,
  runMeta,
  runStatusLabel,
  runWhen,
  useRunTranscript,
  useTaskRuns,
} from "../../client/agent-scheduled.ts";

export function RunHistory({
  task,
  agent,
  now,
}: {
  task: ScheduledTask;
  agent: AgentScheduledTasks;
  now: number;
}) {
  const runs = useTaskRuns(task);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-1">
      <h2 className="pb-1 text-sm font-medium text-foreground">History</h2>
      {runs.isLoading ? (
        <p className="py-2 text-sm text-muted-foreground">Loading…</p>
      ) : runs.isError ? (
        <p className="flex items-center gap-2 py-2 text-sm text-destructive-foreground">
          {readableError(runs.error)}
          <Button size="xs" variant="ghost" onClick={() => void runs.refetch()}>
            Retry
          </Button>
        </p>
      ) : !runs.data?.length ? (
        <p className="py-2 text-sm text-muted-foreground">It hasn't run yet.</p>
      ) : (
        runs.data.map((run) => (
          <RunRow
            key={run.id}
            task={task}
            agent={agent}
            run={run}
            now={now}
            open={open === run.id}
            onToggle={() => setOpen(open === run.id ? null : run.id)}
          />
        ))
      )}
    </div>
  );
}

function RunRow({
  task,
  agent,
  run,
  now,
  open,
  onToggle,
}: {
  task: ScheduledTask;
  agent: AgentScheduledTasks;
  run: TaskRun;
  now: number;
  open: boolean;
  onToggle: () => void;
}) {
  const failed = run.status === "error";
  const Icon = failed
    ? CircleAlertIcon
    : run.status === "skipped"
      ? CircleMinusIcon
      : CircleCheckIcon;
  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="-mx-2 flex min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm outline-none hover:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        <Icon
          aria-label={runStatusLabel(run)}
          className={cn(
            "size-3.5 shrink-0",
            failed ? "text-destructive-foreground" : "text-muted-foreground",
          )}
        />
        <span className="min-w-0 flex-1 truncate text-foreground" title={agoText(run.at, now)}>
          {runWhen(run, now)}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{runMeta(run)}</span>
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-90",
          )}
        />
      </button>
      {open ? <RunTranscript task={task} agent={agent} run={run} /> : null}
    </div>
  );
}

function RunTranscript({
  task,
  agent,
  run,
}: {
  task: ScheduledTask;
  agent: AgentScheduledTasks;
  run: TaskRun;
}) {
  const delivery = runDelivery(run, agent);
  const { transcript, text } = useRunTranscript(task, run);
  return (
    <div className="ms-7 me-2 mb-2 flex flex-col gap-2 border-s border-border/70 ps-3 pt-1 text-sm">
      {run.error ? <p className="text-destructive-foreground">{run.error}</p> : null}
      {delivery ? (
        <p
          className={cn(
            "text-xs",
            delivery.tone === "warning" ? "text-warning-foreground" : "text-muted-foreground",
          )}
        >
          {delivery.text}
        </p>
      ) : null}
      {transcript.isLoading ? (
        <p className="text-muted-foreground">Loading…</p>
      ) : transcript.isError ? (
        <p className="flex items-center gap-2 text-muted-foreground">
          Couldn't load what it wrote: {readableError(transcript.error)}
          <Button size="xs" variant="ghost" onClick={() => void transcript.refetch()}>
            Retry
          </Button>
        </p>
      ) : text ? (
        <ChatMarkdown text={text} />
      ) : run.summary ? (
        <ChatMarkdown text={run.summary} />
      ) : run.error ? null : (
        <p className="text-muted-foreground">It had nothing to say.</p>
      )}
    </div>
  );
}
