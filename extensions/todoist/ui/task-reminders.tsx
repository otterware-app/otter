import { Trash2Icon } from "lucide-react";
import { readableError } from "@otter/client/errors";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button, IconButton } from "@otter/ui/components/button";
import { Input } from "@otter/ui/components/input";
import { useTodoistApi } from "./session";
import type { useTaskActions } from "./task-actions";

export function TaskReminders({
  taskId,
  actions,
}: {
  taskId: string;
  actions: ReturnType<typeof useTaskActions>;
}) {
  const todoistApi = useTodoistApi();
  const reminders = useQuery({
    queryKey: ["todoist", "reminders", taskId, todoistApi.owner],
    queryFn: () => todoistApi.todoistReminders(taskId),
    retry: false,
  });
  const [due, setDue] = useState("");
  const refresh = () => {
    void reminders.refetch();
  };
  const add = () =>
    actions.run(
      "add:" + due.trim(),
      (requestId) => todoistApi.addTodoistReminder({ itemId: taskId, due: due.trim(), requestId }),
      () => {
        setDue("");
        refresh();
      },
    );
  const remove = (id: string) =>
    actions.run(
      "delete:" + id,
      (requestId) => todoistApi.deleteTodoistReminder(id, requestId),
      refresh,
    );
  return (
    <fieldset
      onKeyDown={(e) => e.stopPropagation()}
      disabled={actions.pending}
      className="flex flex-col gap-2 border-t pt-3"
    >
      <legend className="text-sm font-medium">Reminders</legend>
      <p className="text-xs text-muted-foreground">
        Todoist sends reminders using your notification settings. Include a time, e.g. tomorrow at
        9am. Reminder changes are saved immediately.
      </p>
      {reminders.isLoading ? <p>Loading reminders…</p> : null}
      {reminders.isError ? (
        <p role="alert">
          {readableError(reminders.error)}{" "}
          <button type="button" className="underline" onClick={() => void reminders.refetch()}>
            Retry
          </button>
        </p>
      ) : null}
      {reminders.data?.map((r) => (
        <div key={r.id} className="flex items-center justify-between text-sm">
          <span>
            {r.type === "relative"
              ? `${r.minute_offset} minutes before due`
              : r.due?.string || r.due?.date || "Reminder"}
          </span>
          <IconButton label="Remove reminder" onClick={() => remove(r.id)}>
            <Trash2Icon className="size-4" />
          </IconButton>
        </div>
      ))}
      <div className="flex gap-2">
        <Input
          aria-label="Reminder date and time"
          value={due}
          onChange={(e) => setDue(e.target.value)}
          maxLength={200}
          placeholder="Tomorrow at 9am"
        />
        <Button disabled={!due.trim() || actions.pending} onClick={add}>
          Add reminder
        </Button>
      </div>
    </fieldset>
  );
}
