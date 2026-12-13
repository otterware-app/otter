import type { AgentScheduledTasks, ScheduledTask } from "@otter/contracts/scheduled";
import { Dialog } from "@otter/ui/components/dialog";
import { Field } from "@otter/ui/components/field";
import { Input } from "@otter/ui/components/input";
import { Textarea } from "@otter/ui/components/textarea";
import { agentContribution } from "@otter/otter-web/extension-kit/extensions/registry";
import { useTaskEditor } from "../../client/scheduled-editor.ts";
import { useAgentProviders } from "../../client/agent-providers.ts";
import { RepeatFields, ResultsField, SelectField } from "./task-fields";

export function TaskEditor({
  task,
  agents,
  onClose,
  onCreated,
}: {
  task: ScheduledTask | null;
  agents: AgentScheduledTasks[];
  onClose: () => void;
  onCreated: (key: string) => void;
}) {
  const providers = useAgentProviders().data?.providers ?? [];
  const editor = useTaskEditor({
    task,
    agents,
    providers,
    subAgents: (kind) => Boolean(agentContribution(kind)?.subAgents),
    onCreated,
  });

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      size="large"
      title={task ? "Edit task" : "New scheduled task"}
      description={
        task ? undefined : "The agent runs it on its own, on time, whether or not Otter is open."
      }
      confirmLabel={editor.busy ? "Saving…" : task ? "Save" : "Schedule"}
      confirmDisabled={editor.busy || !editor.owner}
      onConfirm={editor.save}
    >
      <div className="flex flex-col gap-4">
        {task ? null : (
          <Field label="Agent">
            <SelectField
              label="Agent"
              value={editor.owner}
              onChange={editor.setOwner}
              options={editor.owners}
            />
          </Field>
        )}
        <Field label="Name">
          <Input
            value={editor.name}
            maxLength={200}
            placeholder="Morning brief"
            onChange={(e) => editor.setName(e.target.value)}
          />
        </Field>
        {editor.asksPrompt ? (
          <Field label="What should it do?">
            <Textarea
              value={editor.prompt}
              rows={4}
              maxLength={5000}
              placeholder="Summarise what came in overnight and what's on my calendar today."
              onChange={(e) => editor.setPrompt(e.target.value)}
              className="max-h-64 min-h-24"
            />
          </Field>
        ) : null}
        {editor.picksModel ? (
          <Field label="Model">
            <SelectField
              label="Model"
              value={editor.modelValue}
              onChange={editor.setModel}
              options={editor.modelOptions}
            />
          </Field>
        ) : null}
        <Field label="When">
          <div className="flex flex-wrap items-center gap-2">
            <RepeatFields when={editor.when} onChange={editor.setWhen} />
            {editor.zoned ? (
              <SelectField
                label="Time zone"
                value={editor.zoneValue}
                onChange={editor.setZone}
                className="max-w-52 min-w-0"
                options={editor.zoneOptions}
              />
            ) : null}
          </div>
          {editor.summary ? (
            <p aria-live="polite" className="text-xs text-muted-foreground">
              {editor.summary}
            </p>
          ) : null}
        </Field>
        {editor.agentTasks && editor.routes ? (
          <ResultsField
            task={task}
            agent={editor.agentTasks}
            agentId={editor.agentId}
            value={editor.destination}
            onChange={editor.setDestination}
          />
        ) : null}
        {editor.needsDeliveries ? (
          <p className="text-xs text-muted-foreground">
            To get results in Otter, set up Messages from your agents in {editor.ownerName}'s
            settings.
          </p>
        ) : null}
        {editor.error ? (
          <p role="alert" className="text-sm text-destructive-foreground">
            {editor.error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
