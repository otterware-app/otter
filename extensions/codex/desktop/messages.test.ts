import { beforeEach, expect, it, vi } from "vite-plus/test";

vi.mock("@otter/otter-desktop/extension-kit", () => ({}));
const { handleNotification, toolOutput } = await import("./messages.ts");
type Session = Parameters<typeof handleNotification>[0];

let log: unknown[][];
let session: Session;

beforeEach(() => {
  log = [];
  const record =
    (name: string) =>
    (...args: unknown[]) =>
      void log.push([name, ...args]);
  session = {
    threadId: "thread",
    turn: {
      requestId: "r",
      emit: record("emit"),
      turnId: null,
      error: null,
      text: { start: record("start"), append: record("append"), snapshot: record("snapshot") },
      finish: record("finish"),
    },
  } as unknown as Session;
});

const receive = (method: string, params: Record<string, unknown> = {}) => {
  log = [];
  handleNotification(session, { method, params });
  return log;
};
const done = ["emit", { requestId: "r", type: "done", responseId: null }];
const error = (message: string) => ["emit", { requestId: "r", type: "error", message }];
const command = { type: "commandExecution", id: "x", command: "pwd", aggregatedOutput: "/w" };

it("keeps the first turn id it hears", () => {
  receive("turn/started");
  expect(session.turn!.turnId).toBeNull();
  receive("turn/started", { turn: { id: "one" } });
  receive("turn/started", { turn: { id: "two" } });
  expect(session.turn!.turnId).toBe("one");
});

it("streams text and shows tools with their output", () => {
  expect(receive("item/started", { item: { type: "agentMessage", id: "a" } })).toEqual([
    ["start", "a"],
  ]);
  expect(receive("item/agentMessage/delta", { delta: "Hi" })).toEqual([["append", "Hi"]]);
  expect(receive("item/agentMessage/delta", { delta: "" })).toEqual([]);
  expect(receive("item/agentMessage/delta")).toEqual([]);
  expect(receive("item/completed", { item: { type: "agentMessage", text: "Hi." } })).toEqual([
    ["snapshot", "Hi."],
  ]);
  expect(receive("item/completed", { item: { type: "agentMessage" } })).toEqual([]);
  expect(receive("item/started", { item: command })).toEqual([
    ["emit", expect.objectContaining({ requestId: "r", type: "tool", id: "x" })],
  ]);
  expect(receive("item/completed", { item: command })).toEqual([
    ["emit", { requestId: "r", type: "toolResult", id: "x", output: "/w" }],
  ]);
  expect(receive("item/started", { item: { type: "reasoning" } })).toEqual([]);
});

it("ignores another thread, another turn, unknown methods, and anything between turns", () => {
  expect(receive("item/agentMessage/delta", { threadId: "other", delta: "x" })).toEqual([]);
  expect(receive("item/agentMessage/delta", { threadId: "thread", delta: "x" })).toHaveLength(1);
  expect(receive("thread/tokenUsage/updated")).toEqual([]);
  session.turn!.turnId = "one";
  expect(receive("turn/completed", { turn: { id: "two", status: "completed" } })).toEqual([]);
  session.turn = null;
  expect(receive("turn/completed", { turn: { status: "completed" } })).toEqual([]);
});

it.each([
  [{ status: "completed" }, done],
  [{ id: "one", status: "interrupted" }, error("cancelled")],
  [{ status: "failed", error: { message: "Broke" } }, error("agent_error: Broke")],
  [{ status: "failed" }, error("agent_error")],
])("ends the turn as %j", (turn, event) => {
  session.turn!.turnId = "one";
  expect(receive("turn/completed", { turn })).toEqual([event, ["finish"]]);
});

it("reports the last error Codex won't retry when the turn fails without one", () => {
  receive("error", { willRetry: true, error: { message: "Retrying" } });
  expect(session.turn!.error).toBeNull();
  receive("error");
  expect(session.turn!.error).toBe("agent_error");
  receive("error", { error: { message: "Offline" } });
  expect(receive("turn/completed", { turn: { status: "failed" } })).toEqual([
    error("agent_error: Offline"),
    ["finish"],
  ]);
});

it.each([
  [{ type: "commandExecution", aggregatedOutput: null }, "(done)"],
  [{ type: "mcpToolCall", error: { message: "No" }, result: { content: [{ text: "x" }] } }, "No"],
  [{ type: "mcpToolCall", result: { content: [{ text: "a" }, {}, { text: "b" }] } }, "a\n\nb"],
  [{ type: "mcpToolCall", error: null, result: null }, "(done)"],
  [{ type: "dynamicToolCall", contentItems: [{ text: "a" }, { text: "b" }] }, "a\nb"],
  [{ type: "fileChange", changes: [{ path: "a.ts" }, { path: "b.ts" }] }, "a.ts\nb.ts"],
  [{ type: "webSearch" }, "(done)"],
])("reads the output of %j", (item, output) => {
  expect(toolOutput(item)).toBe(output);
});
