import * as Effect from "effect/Effect";
import { z } from "zod";
import { attempt, evaluate, broadcast, selectedMessageLink } from "@otter/core/extension-kit";
import {
  todoistTaskInput,
  todoistTaskUpdate,
  todoistReminderInput,
} from "@otter/contracts/todoist";

import {
  assertConnection,
  connection,
  replaceCredential,
  todoistAccessToken,
} from "./todoist-auth.ts";

export { todoistStatus, signInTodoist as authorizeTodoist } from "./todoist-auth.ts";

const API = "https://api.todoist.com/api/v1";

const named = z.object({ id: z.string(), name: z.string() });
const due = z.looseObject({ date: z.string(), string: z.string().catch("") });
const task = z.looseObject({
  id: z.string(),
  content: z.string(),
  description: z.string().nullish().catch(undefined),
  project_id: z.string().nullish().catch(undefined),
  priority: z.number().nullish().catch(undefined),
  section_id: z.string().nullish(),
  responsible_uid: z.string().nullish(),
  labels: z.array(z.string()).optional().catch(undefined),
  due: due
    .extend({ is_recurring: z.boolean().catch(false) })
    .nullish()
    .catch(null),
});
const pageOf = <T>(item: z.ZodType<T>) =>
  z.object({
    results: z.array(z.unknown()).transform((values) =>
      values.flatMap((value) => {
        const parsed = item.safeParse(value);
        return parsed.success ? [parsed.data] : [];
      }),
    ),
    next_cursor: z.string().nullable().default(null),
  });
const unreachable = () =>
  new Error("Could not reach Todoist. Check your connection and try again.");
const unreadable = () => new Error("Todoist returned an unreadable response. Try again shortly.");
const request = Effect.fnUntraced(function* <T>(
  schema: z.ZodType<T>,
  path: string,
  options: { token?: string; form?: URLSearchParams } = {},
  owner = connection(),
): Effect.fn.Return<T, Error> {
  const token = options.token ?? (yield* todoistAccessToken(undefined, owner));
  yield* assertConnection(owner);
  if (!token) return yield* Effect.fail(new Error("Connect Todoist in Settings → Accounts first."));
  let readingBody = false;
  const ask = Effect.fnUntraced(
    function* (token: string) {
      const signal = yield* Effect.abortSignal;
      const response = yield* attempt(() =>
        fetch(`${API}${path}`, {
          method: options.form === undefined ? "GET" : "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            ...(options.form === undefined
              ? {}
              : { "Content-Type": "application/x-www-form-urlencoded" }),
          },
          body: options.form,
          signal,
          redirect: "error",
          credentials: "omit",
        }),
      ).pipe(Effect.mapError(unreachable));
      yield* assertConnection(owner);
      if (!response.ok) return { status: response.status };
      readingBody = true;
      const body =
        response.status === 204
          ? ""
          : yield* attempt(() => response.text()).pipe(Effect.mapError(unreadable));
      yield* assertConnection(owner);
      const value = yield* evaluate(() => schema.parse(body ? JSON.parse(body) : undefined)).pipe(
        Effect.mapError(unreadable),
      );
      return { value };
    },
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: 20_000,
      orElse: () => Effect.fail(readingBody ? unreadable() : unreachable()),
    }),
  );
  let response = yield* ask(token);
  if (response.status === 401 && !options.token) {
    const refreshed = yield* todoistAccessToken(token, owner);
    yield* assertConnection(owner);
    if (refreshed) response = yield* ask(refreshed);
  }
  if (response.status !== undefined) {
    if (response.status === 401)
      return yield* Effect.fail(
        new Error("Todoist rejected this token. Reconnect in Settings → Accounts."),
      );
    if (response.status === 403)
      return yield* Effect.fail(
        new Error("Todoist did not allow this action. Check your project permissions."),
      );
    if (response.status === 429)
      return yield* Effect.fail(
        new Error("Todoist is receiving too many requests. Wait a moment, then try again."),
      );
    if (response.status === 404)
      return yield* Effect.fail(
        new Error("This Todoist task or project no longer exists. Refresh and try again."),
      );
    if (response.status === 400)
      return yield* Effect.fail(
        new Error(
          "Todoist could not accept this task. Check the task fields or filter expression.",
        ),
      );
    return yield* Effect.fail(
      new Error(`Todoist is unavailable (${response.status}). Try again shortly.`),
    );
  }
  return response.value;
});

export const connectTodoist = Effect.fnUntraced(function* (token: unknown) {
  if (typeof token !== "string" || !token.trim() || /\s/.test(token.trim()) || token.length > 512)
    return yield* Effect.fail(new Error("Enter a valid Todoist API token."));
  const cleaned = token.trim();
  const owner = connection();
  yield* request(z.unknown(), "/projects?limit=1", { token: cleaned }, owner);
  yield* replaceCredential(cleaned, owner);
});

export const disconnectTodoist = Effect.fnUntraced(function* () {
  yield* replaceCredential(null);
});

export const todoistProjects = () => allPages(named, "/projects");

export function todoistTasks(projectId?: string, cursor?: string, filter?: string) {
  const query = new URLSearchParams({ limit: "50" });
  if (projectId) query.set("project_id", projectId);
  if (cursor) query.set("cursor", cursor);
  if (filter) {
    query.delete("project_id");
    query.set("query", filter);
    query.set("lang", "en");
  }
  return request(pageOf(task), `/tasks${filter ? "/filter" : ""}?${query}`);
}

/** Sync command UUIDs make retries safe without custom headers (Todoist's CORS
 * policy only allows Authorization and Content-Type in browsers). */
const command = Effect.fnUntraced(function* (
  owner: ReturnType<typeof connection>,
  type:
    | "item_add"
    | "item_close"
    | "item_update"
    | "item_move"
    | "reminder_add"
    | "reminder_delete",
  requestId: string,
  args: Record<string, unknown>,
) {
  const result = yield* request(
    z.object({ sync_status: z.record(z.string(), z.unknown()).optional() }).nullish(),
    "/sync",
    {
      form: new URLSearchParams({
        commands: JSON.stringify([
          { type, uuid: requestId, ...(type.endsWith("_add") ? { temp_id: requestId } : {}), args },
        ]),
      }),
    },
    owner,
  );
  yield* assertConnection(owner);
  if (result?.sync_status?.[requestId] !== "ok")
    return yield* Effect.fail(
      new Error(
        "Todoist could not save this change. Check the task, project permissions and due date, then try again.",
      ),
    );
});

export const createTodoistTask = Effect.fnUntraced(function* (input: unknown) {
  const owner = connection();
  const p = yield* evaluate(() => todoistTaskInput.parse(input));
  let description = p.description;
  const email = p.email;
  if (email) {
    const link = yield* attempt(() => selectedMessageLink(email));
    yield* assertConnection(owner);
    description = `${description}${description ? "\n\n" : ""}[Open conversation in Otter](${link})`;
  }
  yield* command(owner, "item_add", p.requestId, {
    content: p.content,
    description,
    project_id: p.projectId,
    due: p.due ? { string: p.due } : undefined,
    priority: p.priority,
    section_id: p.sectionId,
    responsible_uid: p.assigneeId,
    labels: p.labels,
  });
  yield* assertConnection(owner);
  broadcast("todoist:tasksChanged");
}, Effect.uninterruptible);

export const completeTodoistTask = Effect.fnUntraced(function* (id: string, requestId: string) {
  const owner = connection();
  yield* command(owner, "item_close", requestId, { id });
  yield* assertConnection(owner);
  broadcast("todoist:tasksChanged", { completedId: id });
}, Effect.uninterruptible);

const allPages = Effect.fnUntraced(function* <T>(
  item: z.ZodType<T>,
  path: string,
  params: Record<string, string> = {},
) {
  const owner = connection();
  const results: T[] = [];
  let cursor: string | null = null;
  const seen = new Set<string>();
  do {
    const query = new URLSearchParams({ ...params, limit: "200" });
    if (cursor) query.set("cursor", cursor);
    const page: { results: T[]; next_cursor: string | null } = yield* request(
      pageOf(item),
      `${path}?${query}`,
      {},
      owner,
    );
    yield* assertConnection(owner);
    results.push(...page.results);
    cursor = page.next_cursor;
    if (cursor && seen.has(cursor))
      return yield* Effect.fail(new Error("Todoist returned a repeated page. Try refreshing."));
    if (cursor) seen.add(cursor);
  } while (cursor);
  return results;
});
export const todoistLabels = () => allPages(named, "/labels");
export const todoistSections = (projectId: string) =>
  allPages(named.extend({ project_id: z.string().catch(projectId) }), "/sections", {
    project_id: projectId,
  });
export const todoistCollaborators = (projectId: string) =>
  allPages(
    named.extend({ email: z.string().catch("") }),
    `/projects/${encodeURIComponent(projectId)}/collaborators`,
  );
export const todoistReminders = (taskId: string) =>
  allPages(
    z.object({
      id: z.string(),
      type: z.string().catch(""),
      minute_offset: z.number().catch(0),
      due: due.nullable().catch(null),
    }),
    "/reminders",
    { task_id: taskId },
  );

export const updateTodoistTask = Effect.fnUntraced(function* (input: unknown) {
  const owner = connection();
  const p = yield* evaluate(() => todoistTaskUpdate.parse(input));
  // Each operation has a stable UUID so a retry can finish a partially applied save.
  if (p.projectId || p.sectionId !== undefined) {
    if (!p.sectionId && !p.projectId)
      return yield* Effect.fail(new Error("Choose a destination project."));
    yield* command(owner, "item_move", p.moveRequestId, {
      id: p.id,
      ...(p.sectionId ? { section_id: p.sectionId } : { project_id: p.projectId }),
    });
    yield* assertConnection(owner);
    broadcast("todoist:tasksChanged");
  }
  yield* command(owner, "item_update", p.requestId, {
    id: p.id,
    content: p.content,
    description: p.description,
    priority: p.priority,
    labels: p.labels,
    responsible_uid: p.assigneeId,
    due: p.due === undefined ? undefined : p.due ? { string: p.due } : null,
  });
  yield* assertConnection(owner);
  broadcast("todoist:tasksChanged");
}, Effect.uninterruptible);
export const addTodoistReminder = Effect.fnUntraced(function* (input: unknown) {
  const p = yield* evaluate(() => todoistReminderInput.parse(input));
  yield* command(connection(), "reminder_add", p.requestId, {
    item_id: p.itemId,
    type: "absolute",
    due: { string: p.due },
  });
}, Effect.uninterruptible);
export const deleteTodoistReminder = Effect.fnUntraced(function* (id: string, requestId: string) {
  yield* command(connection(), "reminder_delete", requestId, { id });
}, Effect.uninterruptible);
