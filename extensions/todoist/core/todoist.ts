import { OperationFailed, ProviderSignedOut } from "@otter/contracts/failures";
import type { Scope } from "effect/Scope";
import {
  attempt,
  evaluate,
  broadcast,
  selectedMessageLink,
  providerRefusal,
  providerFailure,
  retryAt,
  ProviderOffline,
  ProviderTimedOut,
  type ProviderFailure,
} from "@otter/core/extension-kit";
import { readableItems } from "@otter/shared/schema";
import * as Option from "effect/Option";
import { recordKey } from "@otter/contracts/formats";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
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

const named = S.Struct({ id: S.String, name: S.String });
const due = S.StructWithRest(
  S.Struct({
    date: S.String,
    string: S.String.pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(""))),
      S.withDecodingDefault(Effect.succeed("")),
    ),
  }),
  [S.Record(recordKey, S.Unknown)],
);
const task = S.StructWithRest(
  S.Struct({
    id: S.String,
    content: S.String,
    description: S.optional(S.NullOr(S.String)).pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
    ),
    project_id: S.optional(S.NullOr(S.String)).pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
    ),
    priority: S.optional(S.NullOr(S.Finite)).pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
    ),
    section_id: S.optional(S.NullOr(S.String)),
    responsible_uid: S.optional(S.NullOr(S.String)),
    labels: S.optional(S.mutable(S.Array(S.String))).pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
    ),
    due: S.optional(
      S.NullOr(
        S.StructWithRest(
          S.Struct({
            ...due.schema.fields,
            is_recurring: S.Boolean.pipe(
              S.catchDecoding(() => Effect.succeed(Option.some(false))),
              S.withDecodingDefault(Effect.succeed(false)),
            ),
          }),
          due.records,
        ),
      ),
    ).pipe(S.catchDecoding(() => Effect.succeed(Option.some(null)))),
  }),
  [S.Record(recordKey, S.Unknown)],
);
const pageOf = <T>(item: S.Decoder<T>) =>
  S.decodeUnknownEffect(
    S.Struct({
      results: readableItems(item),
      next_cursor: S.NullOr(S.String).pipe(S.withDecodingDefault(Effect.succeed(null))),
    }),
  );
const readNamed = pageOf(named);
const readSections = pageOf(
  S.Struct({
    ...named.fields,
    project_id: S.optional(S.String).pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
    ),
  }),
);
const readTasks = pageOf(task);
const readUnknown = S.decodeUnknownEffect(S.Unknown);
const readInput = S.decodeUnknownEffect(todoistTaskInput);
const readUpdate = S.decodeUnknownEffect(todoistTaskUpdate);
const readReminder = S.decodeUnknownEffect(todoistReminderInput);
const readSync = S.decodeUnknownEffect(
  S.optional(S.NullOr(S.Struct({ sync_status: S.optional(S.Record(recordKey, S.Unknown)) }))),
);
const readCollaborators = pageOf(
  S.Struct({
    ...named.fields,
    email: S.String.pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(""))),
      S.withDecodingDefault(Effect.succeed("")),
    ),
  }),
);
const readReminders = pageOf(
  S.Struct({
    id: S.String,
    type: S.String.pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(""))),
      S.withDecodingDefault(Effect.succeed("")),
    ),
    minute_offset: S.Finite.pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(0))),
      S.withDecodingDefault(Effect.succeed(0)),
    ),
    due: S.NullOr(due).pipe(
      S.catchDecoding(() => Effect.succeed(Option.some(null))),
      S.withDecodingDefaultType(Effect.succeed(null)),
    ),
  }),
);
const unavailable = "Could not reach Todoist. Check your connection and try again.";
const refusals: Record<number, string> = {
  401: "Todoist rejected this token. Reconnect in Settings → Accounts.",
  403: "Todoist did not allow this action. Check your project permissions.",
  429: "Todoist is receiving too many requests. Wait a moment, then try again.",
  404: "This Todoist task or project no longer exists. Refresh and try again.",
  400: "Todoist could not accept this task. Check the task fields or filter expression.",
};
const unreadable = () =>
  new OperationFailed({ message: "Todoist returned an unreadable response. Try again shortly." });
const request = Effect.fnUntraced(function* <T>(
  decode: (value: unknown) => Effect.Effect<T, S.SchemaError>,
  path: string,
  options: { token?: string; form?: URLSearchParams } = {},
  owner = connection(),
): Effect.fn.Return<T, OperationFailed | ProviderFailure> {
  const token =
    options.token ??
    (yield* todoistAccessToken(undefined, owner).pipe(Effect.mapError(providerFailure)));
  yield* assertConnection(owner).pipe(Effect.mapError(providerFailure));
  if (!token)
    return yield* Effect.fail(
      new ProviderSignedOut({ message: "Connect Todoist in Settings → Accounts first." }),
    );
  let readingBody = false;
  const ask = Effect.fnUntraced(
    function* (token: string): Effect.fn.Return<T, OperationFailed | ProviderFailure, Scope> {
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
      ).pipe(Effect.mapError(() => new ProviderOffline({ message: unavailable })));
      yield* assertConnection(owner).pipe(Effect.mapError(providerFailure));
      if (!response.ok) {
        const { status } = response;
        return yield* Effect.fail(
          providerRefusal(
            status,
            refusals[status] ?? `Todoist is unavailable (${status}). Try again shortly.`,
            retryAt(response.headers.get("retry-after")),
          ),
        );
      }
      readingBody = true;
      const body =
        response.status === 204
          ? ""
          : yield* attempt(() => response.text()).pipe(Effect.mapError(unreadable));
      yield* assertConnection(owner).pipe(Effect.mapError(providerFailure));
      const value = yield* evaluate((): unknown => (body ? JSON.parse(body) : undefined)).pipe(
        Effect.flatMap(decode),
        Effect.mapError(unreadable),
      );
      return value;
    },
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: 20_000,
      orElse: () =>
        Effect.fail(readingBody ? unreadable() : new ProviderTimedOut({ message: unavailable })),
    }),
  );
  return yield* ask(token).pipe(
    Effect.catchTag("ProviderSignedOut", (failure) =>
      Effect.gen(function* () {
        if (options.token) return yield* Effect.fail(failure);
        const refreshed = yield* todoistAccessToken(token, owner).pipe(
          Effect.mapError(providerFailure),
        );
        yield* assertConnection(owner).pipe(Effect.mapError(providerFailure));
        if (!refreshed) return yield* Effect.fail(failure);
        return yield* ask(refreshed);
      }),
    ),
  );
});

export const connectTodoist = Effect.fnUntraced(function* (token: unknown) {
  if (typeof token !== "string" || !token.trim() || /\s/.test(token.trim()) || token.length > 512)
    return yield* Effect.fail(new Error("Enter a valid Todoist API token."));
  const cleaned = token.trim();
  const owner = connection();
  yield* request(readUnknown, "/projects?limit=1", { token: cleaned }, owner);
  yield* replaceCredential(cleaned, owner);
});

export const disconnectTodoist = Effect.fnUntraced(function* () {
  yield* replaceCredential(null);
});

export const todoistProjects = () => allPages(readNamed, "/projects");

export function todoistTasks(projectId?: string, cursor?: string, filter?: string) {
  const query = new URLSearchParams({ limit: "50" });
  if (projectId) query.set("project_id", projectId);
  if (cursor) query.set("cursor", cursor);
  if (filter) {
    query.delete("project_id");
    query.set("query", filter);
    query.set("lang", "en");
  }
  return request(readTasks, `/tasks${filter ? "/filter" : ""}?${query}`);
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
    readSync,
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
  yield* assertConnection(owner).pipe(Effect.mapError(providerFailure));
  if (result?.sync_status?.[requestId] !== "ok")
    return yield* Effect.fail(
      new Error(
        "Todoist could not save this change. Check the task, project permissions and due date, then try again.",
      ),
    );
});

export const createTodoistTask = Effect.fnUntraced(function* (input: unknown) {
  const owner = connection();
  const p = yield* readInput(input);
  let description = p.description;
  const email = p.email;
  if (email) {
    const link = yield* selectedMessageLink(email);
    yield* assertConnection(owner).pipe(Effect.mapError(providerFailure));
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
  yield* assertConnection(owner).pipe(Effect.mapError(providerFailure));
  broadcast("todoist:tasksChanged");
}, Effect.uninterruptible);

export const completeTodoistTask = Effect.fnUntraced(function* (id: string, requestId: string) {
  const owner = connection();
  yield* command(owner, "item_close", requestId, { id });
  yield* assertConnection(owner).pipe(Effect.mapError(providerFailure));
  broadcast("todoist:tasksChanged", { completedId: id });
}, Effect.uninterruptible);

const allPages = Effect.fnUntraced(function* <T>(
  decode: (
    value: unknown,
  ) => Effect.Effect<{ results: T[]; next_cursor: string | null }, S.SchemaError>,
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
      decode,
      `${path}?${query}`,
      {},
      owner,
    );
    yield* assertConnection(owner).pipe(Effect.mapError(providerFailure));
    results.push(...page.results);
    cursor = page.next_cursor;
    if (cursor && seen.has(cursor))
      return yield* Effect.fail(new Error("Todoist returned a repeated page. Try refreshing."));
    if (cursor) seen.add(cursor);
  } while (cursor);
  return results;
});
export const todoistLabels = () => allPages(readNamed, "/labels");
export const todoistSections = (projectId: string) =>
  allPages(readSections, "/sections", { project_id: projectId }).pipe(
    Effect.map((sections) =>
      sections.map((section) => ({ ...section, project_id: section.project_id ?? projectId })),
    ),
  );
export const todoistCollaborators = (projectId: string) =>
  allPages(readCollaborators, `/projects/${encodeURIComponent(projectId)}/collaborators`);
export const todoistReminders = (taskId: string) =>
  allPages(readReminders, "/reminders", { task_id: taskId });

export const updateTodoistTask = Effect.fnUntraced(function* (input: unknown) {
  const owner = connection();
  const p = yield* readUpdate(input);
  // Each operation has a stable UUID so a retry can finish a partially applied save.
  if (p.projectId || p.sectionId !== undefined) {
    if (!p.sectionId && !p.projectId)
      return yield* Effect.fail(new Error("Choose a destination project."));
    yield* command(owner, "item_move", p.moveRequestId, {
      id: p.id,
      ...(p.sectionId ? { section_id: p.sectionId } : { project_id: p.projectId }),
    });
    yield* assertConnection(owner).pipe(Effect.mapError(providerFailure));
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
  yield* assertConnection(owner).pipe(Effect.mapError(providerFailure));
  broadcast("todoist:tasksChanged");
}, Effect.uninterruptible);
export const addTodoistReminder = Effect.fnUntraced(function* (input: unknown) {
  const p = yield* readReminder(input);
  yield* command(connection(), "reminder_add", p.requestId, {
    item_id: p.itemId,
    type: "absolute",
    due: { string: p.due },
  });
}, Effect.uninterruptible);
export const deleteTodoistReminder = Effect.fnUntraced(function* (id: string, requestId: string) {
  yield* command(connection(), "reminder_delete", requestId, { id });
}, Effect.uninterruptible);
