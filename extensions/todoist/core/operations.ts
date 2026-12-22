import * as Effect from "effect/Effect";
import { evaluate, type ExtensionOperations } from "@otter/core/extension-kit";
import type { TodoistCalls } from "../shared/operations.ts";
import * as todoist from "./todoist.ts";

const optional = (value: unknown) => (typeof value === "string" ? value : undefined);

const requiredId = (id: unknown) =>
  evaluate(() => {
    if (typeof id !== "string" || !id || id.length > 200)
      throw new Error("Invalid Todoist request.");
    return id;
  });

export const operations = {
  "todoist:signIn": (_params, origin) => todoist.authorizeTodoist(origin),
  "todoist:status": () => todoist.todoistStatus(),
  "todoist:disconnect": () => todoist.disconnectTodoist(),
  "todoist:connect": (p) => todoist.connectTodoist(p?.token),
  "todoist:projects": () => todoist.todoistProjects(),
  "todoist:tasks": (p) =>
    todoist.todoistTasks(optional(p?.projectId), optional(p?.cursor), optional(p?.filter)).pipe(
      Effect.map((page) => ({
        ...page,
        results: page.results.map((t) => ({
          ...t,
          description: t.description ?? "",
          project_id: t.project_id ?? "",
          priority: t.priority ?? 1,
          due: t.due ?? null,
        })),
      })),
    ),
  "todoist:create": (params) => todoist.createTodoistTask(params),
  "todoist:labels": () => todoist.todoistLabels(),
  "todoist:sections": (p) => Effect.flatMap(requiredId(p?.projectId), todoist.todoistSections),
  "todoist:collaborators": (p) =>
    Effect.flatMap(requiredId(p?.projectId), todoist.todoistCollaborators),
  "todoist:reminders": (p) => Effect.flatMap(requiredId(p?.id), todoist.todoistReminders),
  "todoist:update": (params) => todoist.updateTodoistTask(params),
  "todoist:addReminder": (params) => todoist.addTodoistReminder(params),
  "todoist:deleteReminder": (p) =>
    Effect.gen(function* () {
      const id = optional(p?.id),
        requestId = optional(p?.requestId);
      if (!id || id.length > 200 || !requestId || !/^[\da-f-]{36}$/i.test(requestId))
        return yield* Effect.fail(new Error("Invalid Todoist reminder request."));
      return yield* todoist.deleteTodoistReminder(id, requestId);
    }),
  "todoist:complete": (p) =>
    Effect.gen(function* () {
      const id = optional(p?.id);
      const requestId = optional(p?.requestId);
      if (!id || id.length > 200 || !requestId || !/^[\da-f-]{36}$/i.test(requestId))
        return yield* Effect.fail(new Error("Invalid Todoist task request."));
      return yield* todoist.completeTodoistTask(id, requestId);
    }),
} satisfies ExtensionOperations<TodoistCalls>;
