import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  EllipsisIcon,
  LockIcon,
  MessageSquareIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  Trash2Icon,
} from "lucide-react";
import type { AgentScheduledTasks, ScheduledTask, TaskRun } from "@otter/contracts/scheduled";
import { readableError } from "@otter/client/errors";
import { ChatMarkdown } from "@otter/otter-web/extension-kit/shell/markdown";
import { Dialog, DialogContent, DialogTitle } from "@otter/ui/components/dialog";
import { EmptyState } from "@otter/ui/components/empty-state";
import { Spinner } from "@otter/ui/components/spinner";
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
  runDelivery,
  runMeta,
  runTaskNow,
  runWhen,
  taskCallout,
  taskEditable,
  taskNext,
  taskResults,
  useAgentName,
  useRunTranscript,
  useTaskAction,
  useTaskModels,
  useTaskRuns,
} from "../../client/agent-scheduled.ts";
import { isQuiet, runLine } from "../../client/scheduled-overview.ts";
import { taskRow } from "./navigation";
import { TaskEditor } from "./task-editor";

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

type AgentName = ReturnType<typeof useAgentName>;

const Heading = ({ children }: { children: ReactNode }) => (
  <h3 className="pb-1 text-xs font-medium text-muted-foreground">{children}</h3>
);

/** One task over the list. ↑ and ↓ go to the tasks beside it, ← and → through what it said. */
export function TaskDialog({
  taskKey,
  task,
  agent,
  agents,
  now,
  onStep,
  onClose,
  onSelectChat,
}: {
  taskKey: string;
  task: ScheduledTask | undefined;
  agent: AgentScheduledTasks | undefined;
  agents: AgentScheduledTasks[];
  now: number;
  onStep: (step: 1 | -1) => void;
  onClose: () => void;
  onSelectChat: (chatId: string) => void;
}) {
  const popup = useRef<HTMLDivElement>(null);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        ref={popup}
        size="xl"
        initialFocus={popup}
        finalFocus={() => taskRow(taskKey) ?? true}
        className="h-[min(42rem,85vh)]"
        onKeyDown={(event) => {
          const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : null;
          if (!step || !ownKey(event)) return;
          event.preventDefault();
          onStep(step);
        }}
      >
        {task && agent ? (
          <TaskPage
            key={taskKey}
            task={task}
            agent={agent}
            agents={agents}
            now={now}
            onClose={onClose}
            onSelectChat={onSelectChat}
          />
        ) : (
          <>
            <DialogTitle className="sr-only">This task is gone</DialogTitle>
            <EmptyState
              className="h-full"
              title="This task is gone"
              description="It was deleted, or its agent can't be reached right now."
              actions={
                <Button size="sm" onClick={onClose}>
                  All scheduled tasks
                </Button>
              }
            />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** An arrow pressed in the dialog itself, not in a menu or another dialog over it. */
const ownKey = (event: KeyboardEvent<HTMLElement>) =>
  !event.metaKey &&
  !event.ctrlKey &&
  !event.altKey &&
  !event.shiftKey &&
  event.currentTarget.contains(event.target as Node) &&
  !(event.target as Element).closest("input, textarea, [contenteditable], [aria-expanded=true]");

function TaskPage({
  task,
  agent,
  agents,
  now,
  onClose,
  onSelectChat,
}: {
  task: ScheduledTask;
  agent: AgentScheduledTasks;
  agents: AgentScheduledTasks[];
  now: number;
  onClose: () => void;
  onSelectChat: (chatId: string) => void;
}) {
  const agentName = useAgentName();
  // As it was when Edit was pressed: saving over a change made since is refused by its revision.
  const [editing, setEditing] = useState<ScheduledTask | null>(null);
  const locked = Boolean(agent.readOnly || agent.error);
  const next = taskNext(task, now);
  return (
    <>
      <header className="flex flex-col gap-1.5 border-b border-border/60 px-6 pt-5 pb-4">
        <div className="flex items-center gap-2">
          <AgentAvatar id={task.provider} agent={task.agent} className="size-4 shrink-0" />
          <DialogTitle className="min-w-0 flex-1 truncate font-reading">{task.name}</DialogTitle>
          {locked ? null : (
            <TaskControls
              task={task}
              onEdit={taskEditable(task, agent) ? () => setEditing(task) : null}
              onDeleted={onClose}
            />
          )}
        </div>
        <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
          {[
            agentName(task.provider, task.agent),
            scheduleText(task.schedule),
            next ?? (task.enabled ? null : "Paused"),
          ]
            .filter(Boolean)
            .join(" · ")}
          {task.running ? <Spinner aria-hidden className="size-3.5 text-info" /> : null}
        </p>
        {agent.readOnly || agent.error ? (
          <p className="text-xs text-muted-foreground">{agent.error ?? agent.readOnly}</p>
        ) : (
          <LockNote task={task} agentName={agentName} />
        )}
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-6 pt-5 pb-8">
        {agent.can.history ? (
          <Runs task={task} agent={agent} now={now} />
        ) : (
          <p className="text-sm text-muted-foreground">
            {taskCallout(task, now) ??
              `${agentName(task.provider)} doesn't keep a history of runs Otter can show.`}
          </p>
        )}
        <TaskResults task={task} now={now} onSelectChat={onSelectChat} />
        <TaskFacts task={task} />
      </div>
      {editing ? (
        <TaskEditor
          task={editing}
          agents={agents}
          onClose={() => setEditing(null)}
          onCreated={() => {}}
        />
      ) : null}
    </>
  );
}

/** What the task said: the latest in full, and the runs before it to pick from. */
function Runs({
  task,
  agent,
  now,
}: {
  task: ScheduledTask;
  agent: AgentScheduledTasks;
  now: number;
}) {
  const query = useTaskRuns(task);
  const [picked, setPicked] = useState<string | null>(null);
  const runs = query.data ?? [];
  const said = runs.filter((run) => !isQuiet(run));
  const shown = said.find((run) => run.id === picked) ?? said[0];
  const quiet = runs.length - said.length;

  const ref = useRef<HTMLDivElement>(null);
  const step = useRef<(by: 1 | -1) => void>(() => {});
  useLayoutEffect(() => {
    step.current = (by) => {
      const run = shown && said[said.indexOf(shown) + by];
      if (run) setPicked(run.id);
    };
  });
  useLayoutEffect(() => {
    const popup = ref.current?.closest<HTMLElement>("[data-slot=dialog-content]");
    if (!popup) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      const by = event.key === "ArrowLeft" ? 1 : event.key === "ArrowRight" ? -1 : null;
      if (by && !(event.target as Element).closest("input, textarea")) step.current(by);
    };
    popup.addEventListener("keydown", onKey);
    return () => popup.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div ref={ref} className="flex flex-col gap-6">
      {query.isLoading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : query.isError ? (
        <p className="flex items-center gap-2 text-sm text-destructive-foreground">
          {readableError(query.error)}
          <Button size="xs" variant="ghost" onClick={() => void query.refetch()}>
            Try again
          </Button>
        </p>
      ) : shown ? (
        <RunResult key={shown.id} task={task} agent={agent} run={shown} now={now} />
      ) : (
        <p className="text-sm text-muted-foreground">
          {runs.length > 0 ? "It had nothing to report in its last runs." : "It hasn't run yet."}
        </p>
      )}
      {said.length > 1 ? (
        <div className="flex flex-col">
          <Heading>What it said</Heading>
          {said.map((run) => (
            <button
              key={run.id}
              type="button"
              aria-pressed={run === shown}
              onClick={() => setPicked(run.id)}
              className={cn(
                "-mx-2 flex min-w-0 cursor-pointer items-baseline gap-3 rounded-lg px-2 py-1 text-left text-body outline-none focus-visible:ring-2 focus-visible:ring-focus-ring",
                run === shown ? "bg-row-highlight" : "hover:bg-foreground/[0.04]",
              )}
            >
              <span className="w-40 shrink-0 text-xs tabular-nums text-muted-foreground">
                {runWhen(run, now)}
              </span>
              <span
                className={cn(
                  "min-w-0 truncate",
                  run.status === "error" ? "text-warning-foreground" : "text-foreground",
                )}
              >
                {runLine(run)}
              </span>
            </button>
          ))}
          {quiet > 0 ? (
            <p className="pt-1 text-xs text-muted-foreground">
              And {quiet} {quiet === 1 ? "run" : "runs"} with nothing to report.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function RunResult({
  task,
  agent,
  run,
  now,
}: {
  task: ScheduledTask;
  agent: AgentScheduledTasks;
  run: TaskRun;
  now: number;
}) {
  const { transcript, text } = useRunTranscript(task, run);
  const delivery = runDelivery(run, agent);
  const said = text || run.summary;
  const nothing = !said && !run.error && !transcript.isLoading;
  return (
    <section aria-live="polite" className="flex flex-col gap-2 text-sm">
      {run.error ? <p className="text-warning-foreground">{run.error}</p> : null}
      {said ? (
        <ChatMarkdown text={said} />
      ) : transcript.isLoading ? (
        <p className="text-muted-foreground">Loading…</p>
      ) : nothing ? (
        <p className="text-muted-foreground">
          {transcript.isError
            ? `Couldn't load what it wrote: ${readableError(transcript.error)}`
            : "It had nothing to say."}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">
        {[runWhen(run, now), runMeta(run)].filter(Boolean).join(" · ")}
      </p>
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
    </section>
  );
}

function LockNote({ task, agentName }: { task: ScheduledTask; agentName: AgentName }) {
  if (!task.managedBy && task.schedule.kind !== "other") return null;
  return (
    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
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
    <div className="flex shrink-0 items-center gap-1">
      <Button
        size="sm"
        disabled={action.isPending || task.running}
        onClick={() => action.mutate(runTaskNow(task))}
      >
        <PlayIcon />
        Run now
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={action.isPending}
        onClick={() => action.mutate(enableTask(task, !task.enabled))}
      >
        {task.enabled ? <PauseIcon /> : <PlayIcon />}
        {task.enabled ? "Pause" : "Turn on"}
      </Button>
      {onEdit ? (
        <Button size="sm" variant="ghost" onClick={onEdit}>
          <PencilIcon />
          Edit
        </Button>
      ) : null}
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
      <Heading>Its chats in Otter</Heading>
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

function TaskFacts({ task }: { task: ScheduledTask }) {
  const models = useTaskModels(task.provider, task.agent ?? "", Boolean(task.model));
  const { prompt, runs, description } = task;
  return (
    <>
      {prompt ? (
        <div className="text-sm text-foreground">
          <Heading>Instructions</Heading>
          <LongText key={prompt} text={prompt} />
        </div>
      ) : runs || description ? (
        <div className="text-sm text-foreground">
          <Heading>What it does</Heading>
          {description}
          {runs ? <span className="block font-mono text-xs break-all">{runs}</span> : null}
        </div>
      ) : null}
      <div className="flex flex-col gap-0.5 text-sm text-muted-foreground">
        <Heading>Results</Heading>
        <p>{deliveryText(task.delivery)}</p>
        {task.deliveryProblem ? (
          <p className="text-warning-foreground">{task.deliveryProblem}</p>
        ) : null}
        {task.failureAlerts ? <p>Failures reported to {task.failureAlerts}</p> : null}
        {task.conditional ? <p>Runs only when its own check says so</p> : null}
        {task.model ? <p>Runs on {modelName(models.data, task.model)}</p> : null}
      </div>
    </>
  );
}
