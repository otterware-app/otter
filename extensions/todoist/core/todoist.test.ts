import * as S from "effect/Schema";
import { recordKey } from "@otter/contracts/formats";
import * as Effect from "effect/Effect";
import { setPlatform } from "@otter/core/testing";
import { selectedMessageLink, type Platform } from "@otter/core/extension-kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { operations } from "./operations.ts";
import {
  updateTodoistTask,
  addTodoistReminder,
  deleteTodoistReminder,
  todoistSections,
  todoistReminders,
  todoistCollaborators,
  completeTodoistTask,
  connectTodoist,
  createTodoistTask,
  disconnectTodoist,
  todoistProjects,
  todoistStatus,
  todoistTasks,
} from "./todoist.ts";

vi.mock("@otter/core/extension-kit", async (original) => ({
  ...(await original<typeof import("@otter/core/extension-kit")>()),
  canImportLocalPreferences: Effect.succeed(true),
  selectedMessageLink: vi.fn(({ messageId }: { messageId: string }) => {
    if (messageId !== "message-1")
      return Effect.fail(new Error("This email is no longer available."));
    return Effect.succeed("https://mail.otterware.app/me%40example.com/INBOX/message-1");
  }),
}));

const secrets = new Map<string, string>();
const fetchMock = vi.fn<typeof fetch>();
const broadcast = vi.fn();
const requestId = "b97b5a38-868b-4dcf-91d2-945626345245";
const success = () => Response.json({ sync_status: { [requestId]: "ok" } });
const readCommands = S.decodeUnknownSync(
  S.fromJsonString(
    S.Array(
      S.StructWithRest(
        S.Struct({
          type: S.String,
          uuid: S.String,
          temp_id: S.optional(S.String),
          args: S.Record(recordKey, S.Unknown),
        }),
        [S.Record(recordKey, S.Unknown)],
      ),
    ),
  ),
);
const body = () => {
  const form = fetchMock.mock.calls.at(-1)?.[1]?.body as URLSearchParams;
  return readCommands(form.get("commands")!)[0]!;
};

beforeEach(() => {
  secrets.clear();
  broadcast.mockClear();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  setPlatform({
    secrets: {
      get: async (key) => secrets.get(key) ?? null,
      set: async (key, value) => {
        secrets.set(key, value);
      },
      delete: async (key) => {
        secrets.delete(key);
      },
    },
    broadcast,
  } as Partial<Platform> as Platform);
});
afterEach(() => vi.unstubAllGlobals());

async function connect() {
  fetchMock.mockResolvedValueOnce(Response.json({ results: [], next_cursor: null }));
  await Effect.runPromise(connectTodoist(" test-token "));
  fetchMock.mockClear();
  broadcast.mockClear();
}

describe("Todoist connection", () => {
  it("verifies a token before saving it and never returns it in status", async () => {
    expect(await Effect.runPromise(todoistStatus())).toEqual({ connected: false });
    await connect();
    expect(await Effect.runPromise(todoistStatus())).toEqual({ connected: true });
    expect(secrets.get("todoist-token")).toBe("test-token");
    await Effect.runPromise(disconnectTodoist());
    expect(await Effect.runPromise(todoistStatus())).toEqual({ connected: false });
    expect(broadcast).toHaveBeenCalledWith("todoist:changed", undefined);
  });

  it("keeps a working token if its replacement is rejected", async () => {
    await connect();
    fetchMock.mockResolvedValueOnce(new Response("secret upstream detail", { status: 401 }));
    await expect(Effect.runPromise(connectTodoist("invalid"))).rejects.toThrow(
      "Todoist rejected this token",
    );
    expect(secrets.get("todoist-token")).toBe("test-token");
    expect(broadcast).not.toHaveBeenCalled();
  });

  it("rejects invalid tokens and disconnected requests without hitting the network", async () => {
    await expect(Effect.runPromise(connectTodoist("bad\ntoken"))).rejects.toThrow(
      "valid Todoist API token",
    );
    await expect(Effect.runPromise(todoistTasks())).rejects.toThrow("Connect Todoist");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([403, 404, 429, 500])(
    "surfaces HTTP %s without exposing upstream contents",
    async (status) => {
      await connect();
      fetchMock.mockResolvedValueOnce(new Response("secret upstream detail", { status }));
      await expect(Effect.runPromise(todoistTasks())).rejects.toThrow(/Todoist/);
    },
  );

  it("reports network failure and does not automatically repeat a write", async () => {
    await connect();
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(Effect.runPromise(completeTodoistTask("one", requestId))).rejects.toThrow(
      "Check your connection",
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("Todoist projects and tasks", () => {
  it("loads every project page and strips unneeded response fields", async () => {
    await connect();
    fetchMock.mockResolvedValueOnce(
      Response.json({ results: [{ id: "1", name: "Work", secret: "omit" }], next_cursor: "a.b" }),
    );
    fetchMock.mockResolvedValueOnce(
      Response.json({ results: [{ id: "2", name: "Home" }], next_cursor: null }),
    );
    expect(await Effect.runPromise(todoistProjects())).toEqual([
      { id: "1", name: "Work" },
      { id: "2", name: "Home" },
    ]);
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain("cursor=a.b");
  });

  it("does not loop forever on a repeated cursor", async () => {
    await connect();
    fetchMock.mockImplementation(async () => Response.json({ results: [], next_cursor: "a.b" }));
    await expect(Effect.runPromise(todoistProjects())).rejects.toThrow("repeated page");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("preserves project filtering while paginating tasks", async () => {
    await connect();
    const page = { results: [{ id: "one", content: "Task" }], next_cursor: "next.page" };
    fetchMock.mockResolvedValueOnce(Response.json(page));
    expect(await Effect.runPromise(todoistTasks("a&b", "page.one"))).toEqual(page);
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.searchParams.get("project_id")).toBe("a&b");
    expect(url.searchParams.get("cursor")).toBe("page.one");
  });

  it("creates an email task using only explicit notes and a link, with safe retry IDs", async () => {
    await connect();
    fetchMock.mockImplementation(async () => success());
    const input = {
      content: " Follow up ",
      description: "My notes",
      projectId: "work",
      due: "every Monday",
      priority: 4,
      requestId,
      email: { accountId: "me@example.com", messageId: "message-1" },
    };
    await Effect.runPromise(createTodoistTask(input));
    const first = body();
    expect(first).toEqual({
      type: "item_add",
      uuid: requestId,
      temp_id: requestId,
      args: {
        content: "Follow up",
        description:
          "My notes\n\n[Open conversation in Otter](https://mail.otterware.app/me%40example.com/INBOX/message-1)",
        project_id: "work",
        due: { string: "every Monday" },
        priority: 4,
      },
    });
    await Effect.runPromise(createTodoistTask(input));
    expect(body()).toEqual(first);
    const options = fetchMock.mock.calls[0]?.[1];
    expect(options?.headers).toEqual({
      Authorization: "Bearer test-token",
      "Content-Type": "application/x-www-form-urlencoded",
    });
    expect(options?.credentials).toBe("omit");
    expect(broadcast).toHaveBeenCalledWith("todoist:tasksChanged", undefined);
  });

  it("supports standalone tasks with Todoist's Inbox and normal priority defaults", async () => {
    await connect();
    fetchMock.mockResolvedValueOnce(success());
    await Effect.runPromise(createTodoistTask({ content: "A task", requestId }));
    expect(body().args).toEqual({ content: "A task", description: "", priority: 1 });
  });

  it("rejects invalid input and missing source emails before creating anything", async () => {
    await connect();
    await expect(
      Effect.runPromise(createTodoistTask({ content: " ", requestId })),
    ).rejects.toThrow();
    await expect(
      Effect.runPromise(createTodoistTask({ content: "Task", priority: 5, requestId })),
    ).rejects.toThrow();
    await expect(
      Effect.runPromise(
        createTodoistTask({
          content: "Task",
          requestId,
          email: { accountId: "me@example.com", messageId: "gone" },
        }),
      ),
    ).rejects.toThrow("no longer available");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("closes tasks with item_close so recurring tasks advance, and rejects per-command errors", async () => {
    await connect();
    fetchMock.mockResolvedValueOnce(success());
    await Effect.runPromise(completeTodoistTask("recurring-task", requestId));
    expect(body()).toEqual({ type: "item_close", uuid: requestId, args: { id: "recurring-task" } });
    broadcast.mockClear();
    fetchMock.mockResolvedValueOnce(
      Response.json({ sync_status: { [requestId]: { error_code: 20 } } }),
    );
    await expect(Effect.runPromise(completeTodoistTask("gone", requestId))).rejects.toThrow(
      "could not save",
    );
    expect(broadcast).not.toHaveBeenCalled();
  });

  it("returns a slow page to the requesting caller only", async () => {
    await connect();
    let finish!: (value: Response) => void;
    fetchMock.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const handler = operations["todoist:tasks"];
    broadcast.mockClear();
    const page = Effect.runPromise(handler({ projectId: "work", owner: null }));
    finish(Response.json({ results: [], next_cursor: null }));
    await expect(page).resolves.toEqual({ results: [], next_cursor: null });
    expect(broadcast).not.toHaveBeenCalled();
  });
});

describe("Todoist task management", () => {
  it("sends server-side filters and preserves them across pages", async () => {
    await connect();
    fetchMock.mockResolvedValueOnce(Response.json({ results: [], next_cursor: null }));
    await Effect.runPromise(todoistTasks(undefined, "a.b", "today | overdue"));
    const url = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(url.pathname).toBe("/api/v1/tasks/filter");
    expect(url.searchParams.get("query")).toBe("today | overdue");
    expect(url.searchParams.get("cursor")).toBe("a.b");
  });
  it("creates task labels, section and assignee using Sync field names", async () => {
    await connect();
    fetchMock.mockResolvedValueOnce(success());
    await Effect.runPromise(
      createTodoistTask({
        content: "Task",
        projectId: "work",
        sectionId: "planning",
        assigneeId: "sam",
        labels: ["followup"],
        requestId,
      }),
    );
    expect(body().args).toMatchObject({
      section_id: "planning",
      responsible_uid: "sam",
      labels: ["followup"],
    });
  });
  it("edits without moving subtasks and leaves an unchanged due date alone", async () => {
    await connect();
    fetchMock.mockResolvedValueOnce(success());
    await Effect.runPromise(
      updateTodoistTask({
        id: "child",
        content: "Edited",
        labels: [],
        assigneeId: null,
        requestId,
        moveRequestId: crypto.randomUUID(),
      }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(body().type).toBe("item_update");
    expect(body().args).toEqual({
      id: "child",
      content: "Edited",
      labels: [],
      responsible_uid: null,
    });
  });
  it("can clear the due date and resume a failed save after moving", async () => {
    await connect();
    const moveRequestId = crypto.randomUUID();
    fetchMock.mockImplementation(async (_url, options) => {
      const c = readCommands((options!.body as URLSearchParams).get("commands")!)[0]!;
      return Response.json({ sync_status: { [c.uuid]: "ok" } });
    });
    const input = {
      id: "one",
      projectId: "work",
      sectionId: "planning",
      due: "",
      requestId,
      moveRequestId,
    };
    await Effect.runPromise(updateTodoistTask(input));
    const first = readCommands(
      (fetchMock.mock.calls[0]![1]!.body as URLSearchParams).get("commands")!,
    )[0];
    expect(first).toEqual({
      type: "item_move",
      uuid: moveRequestId,
      args: { id: "one", section_id: "planning" },
    });
    expect(body().args.due).toBeNull();
    await Effect.runPromise(updateTodoistTask(input));
    expect(
      readCommands((fetchMock.mock.calls[2]![1]!.body as URLSearchParams).get("commands")!)[0],
    ).toEqual(first);
  });
  it("keeps a reminder date when the provider supplies an unreadable display string", async () => {
    await connect();
    fetchMock.mockResolvedValueOnce(
      Response.json({
        results: [{}, { id: "r", due: { date: "2026-03-26", string: 42, future: "kept" } }],
      }),
    );
    expect(await Effect.runPromise(todoistReminders("task"))).toEqual([
      {
        id: "r",
        type: "",
        minute_offset: 0,
        due: { date: "2026-03-26", string: "", future: "kept" },
      },
    ]);
  });
  it("adds a timed reminder for the item, then removes it", async () => {
    await connect();
    fetchMock.mockImplementation(async () => success());
    await Effect.runPromise(
      addTodoistReminder({ itemId: "one", due: "tomorrow at 9am", requestId }),
    );
    expect(body()).toMatchObject({
      type: "reminder_add",
      temp_id: requestId,
      args: { item_id: "one", type: "absolute", due: { string: "tomorrow at 9am" } },
    });
    await Effect.runPromise(deleteTodoistReminder("reminder", requestId));
    expect(body()).toEqual({ type: "reminder_delete", uuid: requestId, args: { id: "reminder" } });
  });
  it("loads project-specific sections and collaborators", async () => {
    await connect();
    fetchMock.mockImplementation(async () => Response.json({ results: [], next_cursor: null }));
    await Effect.runPromise(todoistSections("work"));
    await Effect.runPromise(todoistCollaborators("a/b"));
    expect(String(fetchMock.mock.calls[0]![0])).toContain("project_id=work");
    expect(String(fetchMock.mock.calls[1]![0])).toContain("projects/a%2Fb/collaborators");
  });
});

describe("Todoist connection changes", () => {
  it("does not apply the second part of a task edit or publish its old result after reconnect", async () => {
    await connect();
    const moveRequestId = crypto.randomUUID();
    fetchMock.mockImplementationOnce(async () => {
      await Effect.runPromise(connectTodoist("replacement"));
      return Response.json({ sync_status: { [moveRequestId]: "ok" } });
    });
    fetchMock.mockResolvedValueOnce(Response.json({ results: [] }));
    await expect(
      Effect.runPromise(
        updateTodoistTask({
          id: "task",
          projectId: "elsewhere",
          content: "private",
          requestId,
          moveRequestId,
        }),
      ),
    ).rejects.toThrow("connection changed");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(broadcast.mock.calls.map(([channel]) => channel)).toEqual([
      "todoist:changed",
      "connections:changed",
    ]);
    expect(secrets.get("todoist-token")).toBe("replacement");
  });

  it("never sends an email link to a connection made during the mailbox lookup", async () => {
    await connect();
    fetchMock.mockResolvedValueOnce(Response.json({ results: [] }));
    vi.mocked(selectedMessageLink).mockImplementationOnce(() =>
      connectTodoist("replacement").pipe(
        Effect.as("https://mail.otterware.app/me%40example.com/INBOX/message-1"),
      ),
    );
    await expect(
      Effect.runPromise(
        createTodoistTask({
          content: "personal email",
          requestId,
          email: { accountId: "me@example.com", messageId: "message-1" },
        }),
      ),
    ).rejects.toThrow("connection changed");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe("GET");
  });

  it("keeps a disconnected response from contributing pages to a new project list", async () => {
    await connect();
    fetchMock.mockImplementationOnce(async () => {
      await Effect.runPromise(disconnectTodoist());
      return Response.json({ results: [{ id: "old", name: "Old" }], next_cursor: "next" });
    });
    await expect(Effect.runPromise(todoistProjects())).rejects.toThrow("connection changed");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("ignores an earlier successful verification after disconnect", async () => {
    fetchMock.mockImplementationOnce(async () => {
      await Effect.runPromise(disconnectTodoist());
      return Response.json({ results: [] });
    });
    await expect(Effect.runPromise(connectTodoist("stale"))).rejects.toThrow("connection changed");
    expect(await Effect.runPromise(todoistStatus())).toEqual({ connected: false });
  });
});

it("aborts an unanswered task write at its deadline without replaying it", async () => {
  await connect();
  vi.useFakeTimers();
  try {
    fetchMock.mockImplementationOnce(() => new Promise<Response>(() => {}));
    const failed = expect(Effect.runPromise(completeTodoistTask("one", requestId))).rejects.toThrow(
      "Check your connection",
    );
    await vi.advanceTimersByTimeAsync(20_001);
    await failed;
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("reports a stalled response body as unreadable without repeating the command", async () => {
  await connect();
  vi.useFakeTimers();
  try {
    fetchMock.mockResolvedValueOnce(
      Object.assign(success(), {
        text: () => new Promise<string>(() => {}),
      }),
    );
    const failed = expect(Effect.runPromise(completeTodoistTask("one", requestId))).rejects.toThrow(
      "unreadable response",
    );
    await vi.advanceTimersByTimeAsync(20_001);
    await failed;
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
