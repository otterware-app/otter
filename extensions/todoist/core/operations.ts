import { attempt, type ExtensionOperations } from "@otter/core/extension-kit";
import type { TodoistCalls } from "../shared/operations.ts";
import * as todoist from "./todoist.ts";

const optional = (value: unknown) => (typeof value === "string" ? value : undefined);

function requiredId(id: unknown) {
  if (typeof id !== "string" || !id || id.length > 200) throw new Error("Invalid Todoist request.");
  return id;
}

export const operations = {
  "todoist:signIn": (_params, origin) => attempt(() => todoist.authorizeTodoist(origin)),
  "todoist:status": () => attempt(() => todoist.todoistStatus()),
  "todoist:disconnect": () => attempt(() => todoist.disconnectTodoist()),
  "todoist:connect": (p) =>
    attempt(() => {
      return todoist.connectTodoist(p?.token);
    }),
  "todoist:projects": () => attempt(() => todoist.todoistProjects()),
  "todoist:tasks": (p) =>
    attempt(() => {
      return todoist.todoistTasks(optional(p?.projectId), optional(p?.cursor), optional(p?.filter));
    }),
  "todoist:create": (params) => attempt(() => todoist.createTodoistTask(params)),
  "todoist:labels": () => attempt(() => todoist.todoistLabels()),
  "todoist:sections": (p) => attempt(() => todoist.todoistSections(requiredId(p?.projectId))),
  "todoist:collaborators": (p) =>
    attempt(() => todoist.todoistCollaborators(requiredId(p?.projectId))),
  "todoist:reminders": (p) => attempt(() => todoist.todoistReminders(requiredId(p?.id))),
  "todoist:update": (params) => attempt(() => todoist.updateTodoistTask(params)),
  "todoist:addReminder": (params) => attempt(() => todoist.addTodoistReminder(params)),
  "todoist:deleteReminder": (p) =>
    attempt(() => {
      const id = optional(p?.id),
        requestId = optional(p?.requestId);
      if (!id || id.length > 200 || !requestId || !/^[\da-f-]{36}$/i.test(requestId))
        throw new Error("Invalid Todoist reminder request.");
      return todoist.deleteTodoistReminder(id, requestId);
    }),
  "todoist:complete": (p) =>
    attempt(() => {
      const id = optional(p?.id);
      const requestId = optional(p?.requestId);
      if (!id || id.length > 200 || !requestId || !/^[\da-f-]{36}$/i.test(requestId))
        throw new Error("Invalid Todoist task request.");
      return todoist.completeTodoistTask(id, requestId);
    }),
} satisfies ExtensionOperations<TodoistCalls>;
