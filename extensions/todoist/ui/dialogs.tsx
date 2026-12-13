import { toast } from "@otter/ui/components/toast";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { followTodoist } from "./queries";
import { TaskBrowser } from "./task-browser";
import { TaskEditor } from "./task-editor";
import type { EmailTask, TaskTarget } from "./task-model";

type Request = TaskTarget | { kind: "browse" };
type Visit = { id: number; request: Request; current: () => boolean };

const listeners = new Set<(request: Request) => void>();
export function browseTodoist(): void {
  for (const listener of listeners) listener({ kind: "browse" });
}
export function addEmailToTodoist(email: EmailTask): void {
  for (const listener of listeners) listener({ kind: "create", email });
}

export function TodoistDialogs() {
  const client = useQueryClient();
  const sequence = useRef(0);
  const [visit, setVisit] = useState<Visit | null>(null);
  const show = useCallback((request: Request | null) => {
    const id = ++sequence.current;
    setVisit(request && { id, request, current: () => id === sequence.current });
  }, []);
  useEffect(() => {
    listeners.add(show);
    const stop = followTodoist(client, () => show(null));
    return () => {
      sequence.current++;
      listeners.delete(show);
      stop();
    };
  }, [client, show]);
  if (!visit) return null;
  const { request, current, id } = visit;
  const next = (request: Request | null) => {
    if (current()) show(request);
  };
  if (request.kind === "browse") {
    return (
      <TaskBrowser
        key={id}
        current={current}
        onClose={() => next(null)}
        onCreate={() => next({ kind: "create" })}
        onEdit={(task) => next({ kind: "edit", task })}
      />
    );
  }
  return (
    <TaskEditor
      key={id}
      current={current}
      target={request}
      onOpenSettings={() => next(null)}
      onClose={() => next({ kind: "browse" })}
      onSaved={() =>
        toast.success(
          request.kind === "edit" ? "Task updated in Todoist" : "Task created in Todoist",
          {
            action: { label: "View tasks", onClick: browseTodoist },
          },
        )
      }
    />
  );
}
