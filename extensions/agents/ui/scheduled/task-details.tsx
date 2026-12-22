import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  CircleAlertIcon,
  EllipsisIcon,
  LockIcon,
  MessageSquareIcon,
  PencilIcon,
  PlayIcon,
  Trash2Icon,
} from "lucide-react";
import type { AgentScheduledTasks, ScheduledTask } from "@otter/contracts/scheduled";
import { Dialog } from "@otter/ui/components/dialog";
import { Spinner } from "@otter/ui/components/spinner";
import { Switch } from "@otter/ui/components/switch";
import { AgentAvatar } from "../agent-providers";
import { useChats } from "../../client/chat-store.ts";
import { agoText } from "@otter/client/relative-time";
import { scheduleText } from "../../client/scheduled-text.ts";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { Button, IconButton } from "@otter/ui/components/button";
import { cn } from "@otter/ui/lib/utils";
import {
  deleteTask,
  deliveryText,
  enableTask,
  modelName,
  runTaskNow,
  taskCallout,
  taskEditable,
  taskNext,
  taskResults,
  useAgentName,
  useTaskAction,
  useTaskModels,
} from "../../client/agent-scheduled.ts";
import { RunHistory } from "./run-history";

function TaskMenu({ task, onDeleted }: { task: ScheduledTask; onDeleted: () => void }) {
  const action = useTaskAction();
  const [confirming, setConfirming] = useState(false);
  if (task.managedBy) return null;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<IconButton label={`More for ${task.name}`} className="shrink-0" />}
        >
          <EllipsisIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            variant="destructive"
            icon={<Trash2Icon className="size-4" />}
            onClick={() => setConfirming(true)}
          >
            Delete…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Delete “${task.name}”?`}
        description="It stops running, and its agent forgets it. What it already sent stays where it went."
        confirmLabel="Delete"
        confirmVariant="destructive"
        onConfirm={async () => {
          await action.mutateAsync(deleteTask(task));
          onDeleted();
        }}
      />
    </>
  );
}

function LongText({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && !open) setLong(el.scrollHeight > el.clientHeight + 1);
  }, [open]);
  return (
    <>
      <span
        ref={ref}
        className={cn(
          "whitespace-pre-wrap [overflow-wrap:anywhere]",
          open ? "block" : "line-clamp-8",
        )}
      >
        {text}
      </span>
      {long || open ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="mt-1 cursor-pointer rounded-sm text-xs font-medium text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          {open ? "Show less" : "Show all"}
        </button>
      ) : null}
    </>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 border-b border-border/60 pb-5 last:border-b-0">
      <dt className="text-sm font-medium text-foreground">{label}</dt>
      <dd className="text-sm text-muted-foreground">{children}</dd>
    </div>
  );
}

function Callout({ children }: { children: ReactNode }) {
  return (
    <p className="mt-5 flex items-start gap-2 rounded-lg bg-warning/8 px-3 py-2 text-sm text-warning-foreground">
      <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

type AgentName = ReturnType<typeof useAgentName>;

export function TaskDetails({
  task,
  agent,
  now,
  onEdit,
  onDeleted,
  onSelectChat,
}: {
  task: ScheduledTask;
  agent: AgentScheduledTasks;
  now: number;
  onEdit: () => void;
  onDeleted: () => void;
  onSelectChat: (chatId: string) => void;
}) {
  const agentName = useAgentName();
  const when = taskNext(task, now);
  const callout = taskCallout(task, now);
  return (
    <div className="@container mx-auto flex w-full max-w-5xl flex-col px-8 pt-6 pb-20">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold tracking-tight text-foreground font-reading">
            {task.name}
          </h1>
          {when ? (
            <p className="flex items-center gap-1.5 pt-1.5 text-sm text-muted-foreground">
              {task.running ? <Spinner aria-hidden className="size-3.5 text-info" /> : null}
              {when}
            </p>
          ) : null}
          {task.description && task.prompt ? (
            <p className="pt-1 text-sm text-muted-foreground">{task.description}</p>
          ) : null}
          {agent.readOnly ? null : <LockNote task={task} agentName={agentName} />}
        </div>
        {agent.readOnly ? null : (
          <TaskControls
            task={task}
            onEdit={taskEditable(task, agent) ? onEdit : null}
            onDeleted={onDeleted}
          />
        )}
      </div>
      {callout ? <Callout>{callout}</Callout> : null}
      <div className="mt-6 grid gap-10 border-t border-border/60 pt-6 @3xl:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
        <div className="flex min-w-0 flex-col gap-8">
          {agent.can.history ? (
            <RunHistory task={task} agent={agent} now={now} />
          ) : (
            <p className="text-sm text-muted-foreground">
              {agentName(task.provider)} doesn't keep a history of runs Otter can show.
            </p>
          )}
          <TaskResults task={task} now={now} onSelectChat={onSelectChat} />
        </div>
        <TaskFacts task={task} agentName={agentName} />
      </div>
    </div>
  );
}

function LockNote({ task, agentName }: { task: ScheduledTask; agentName: AgentName }) {
  if (!task.managedBy && task.schedule.kind !== "other") return null;
  return (
    <p className="flex items-center gap-1.5 pt-2 text-xs text-muted-foreground">
      <LockIcon aria-hidden className="size-3.5 shrink-0" />
      {task.managedBy ? (
        <>{task.managedBy} keeps this one: run or pause it here, and change it there.</>
      ) : (
        <>Otter can't change this kind of schedule: change it in {agentName(task.provider)}.</>
      )}
    </p>
  );
}

function TaskControls({
  task,
  onEdit,
  onDeleted,
}: {
  task: ScheduledTask;
  onEdit: (() => void) | null;
  onDeleted: () => void;
}) {
  const action = useTaskAction();
  return (
    <div className="flex shrink-0 items-center gap-3 pt-1">
      <Button
        size="sm"
        disabled={action.isPending || task.running}
        onClick={() => action.mutate(runTaskNow(task))}
      >
        <PlayIcon />
        Run now
      </Button>
      {onEdit ? (
        <Button size="sm" onClick={onEdit}>
          <PencilIcon />
          Edit
        </Button>
      ) : null}
      <label className="flex cursor-pointer items-center gap-2 text-sm text-muted-foreground">
        {task.enabled ? "Active" : "Paused"}
        <Switch
          checked={task.enabled}
          disabled={action.isPending}
          onCheckedChange={(enabled) => action.mutate(enableTask(task, enabled))}
        />
      </label>
      <TaskMenu task={task} onDeleted={onDeleted} />
    </div>
  );
}

function TaskResults({
  task,
  now,
  onSelectChat,
}: {
  task: ScheduledTask;
  now: number;
  onSelectChat: (chatId: string) => void;
}) {
  const conversations = useChats((s) => s.conversations);
  const results = taskResults(conversations, task);
  if (results.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      <h2 className="pb-1 text-sm font-medium text-foreground">Results in Otter</h2>
      {results.map((c) => (
        <button
          key={c.id}
          type="button"
          onClick={() => onSelectChat(c.id)}
          className="-mx-2 flex min-w-0 cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm text-foreground outline-none hover:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          <MessageSquareIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{c.title}</span>
          <span className="shrink-0 text-xs text-muted-foreground">
            {agoText(c.updatedAt, now)}
          </span>
        </button>
      ))}
    </div>
  );
}

function WhatItDoes({ task: { prompt, runs, description } }: { task: ScheduledTask }) {
  if (prompt)
    return (
      <Detail label="Instructions">
        <LongText key={prompt} text={prompt} />
      </Detail>
    );
  if (runs)
    return (
      <Detail label="What it runs">
        <span className="block font-mono text-xs break-all">{runs}</span>
      </Detail>
    );
  return description ? <Detail label="What it does">{description}</Detail> : null;
}

function TaskFacts({ task, agentName }: { task: ScheduledTask; agentName: AgentName }) {
  const models = useTaskModels(task.provider, task.agent ?? "", Boolean(task.model));
  return (
    <dl className="flex min-w-0 flex-col gap-5">
      <WhatItDoes task={task} />
      <Detail label="Repeats">
        {scheduleText(task.schedule)}
        {task.conditional ? (
          <span className="block pt-0.5 text-xs">Only when its own check says so</span>
        ) : null}
      </Detail>
      <Detail label="Agent">
        <span className="flex items-center gap-2">
          <AgentAvatar id={task.provider} agent={task.agent} className="size-4" />
          {agentName(task.provider, task.agent)}
        </span>
      </Detail>
      {task.model ? <Detail label="Model">{modelName(models.data, task.model)}</Detail> : null}
      <Detail label="Results">
        {deliveryText(task.delivery)}
        {task.deliveryProblem ? (
          <span className="flex items-start gap-1.5 pt-1 text-xs text-warning-foreground">
            <CircleAlertIcon aria-hidden className="mt-px size-3.5 shrink-0" />
            {task.deliveryProblem}
          </span>
        ) : null}
      </Detail>
      {task.failureAlerts ? (
        <Detail label="Failures reported to">{task.failureAlerts}</Detail>
      ) : null}
    </dl>
  );
}
