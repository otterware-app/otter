import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { beforeEach, expect, it, vi } from "vite-plus/test";

vi.mock("@otter/otter-desktop/extension-kit", () => ({}));
const { handleMessage } = await import("./messages.ts");
type Session = Parameters<typeof handleMessage>[0];

let log: unknown[][];
let settleTimers: { run: () => void; stopped: boolean }[];
let session: Session;

beforeEach(() => {
  log = [];
  settleTimers = [];
  const record =
    (name: string) =>
    (...args: unknown[]) =>
      void log.push([name, ...args]);
  session = {
    sessionId: "s",
    closed: false,
    hiddenTools: new Set<string>(),
    activity: {
      after: (_ms: number, run: () => void) => {
        const timer = { run, stopped: false };
        settleTimers.push(timer);
        return { interruptUnsafe: () => void (timer.stopped = true) };
      },
    },
    turn: {
      requestId: "r",
      startsSession: false,
      emit: record("emit"),
      text: { start: record("start"), append: record("append"), snapshot: record("snapshot") },
      steers: 0,
      settle: null,
      finish: record("finish"),
    },
  } as unknown as Session;
});

const receive = (...messages: unknown[]) => {
  log = [];
  for (const message of messages) handleMessage(session, message as SDKMessage);
  return log;
};
const stream = (event: unknown) => ({ type: "stream_event", event });
const assistant = (...content: unknown[]) => ({ type: "assistant", message: { content } });
const user = (content: unknown) => ({ type: "user", message: { content } });
const success = { type: "result", subtype: "success" };
const done = ["emit", { requestId: "r", type: "done", responseId: null }];
const error = (message: string) => ["emit", { requestId: "r", type: "error", message }];

const init = { type: "system", subtype: "init" };

it("links a new chat to its session only once Claude Code has started it", () => {
  session.turn!.startsSession = true;
  expect(receive({ type: "system", subtype: "status" })).toEqual([]);
  expect(receive(init, init)).toEqual([
    ["emit", { requestId: "r", type: "session", sessionId: "s" }],
  ]);
});

it("streams text blocks and their deltas only", () => {
  expect(
    receive(
      stream({ type: "message_start" }),
      stream({ type: "content_block_start", content_block: { type: "text", text: "Hi" } }),
      stream({ type: "content_block_start", content_block: { type: "text" } }),
      stream({ type: "content_block_start", content_block: { type: "thinking", text: "x" } }),
      stream({ type: "content_block_delta", delta: { type: "text_delta", text: " there" } }),
      stream({ type: "content_block_delta", delta: { type: "text_delta", text: "" } }),
      stream({ type: "content_block_delta", delta: { type: "input_json_delta", text: "x" } }),
      stream({ type: "message_stop" }),
    ),
  ).toEqual([["start"], ["append", "Hi"], ["append", ""], ["append", " there"]]);
});

it("ignores a stream event without the part it is about", () => {
  expect(
    receive(
      stream({ type: "content_block_start" }),
      stream({ type: "content_block_delta", delta: null }),
    ),
  ).toEqual([]);
});

it("snapshots a message's text before its tools, and hides Claude's own bookkeeping", () => {
  expect(
    receive(
      assistant(
        { type: "tool_use", id: "bash", name: "Bash", input: { command: "pwd" } },
        { type: "text", text: "One" },
        { type: "thinking", text: "private" },
        { type: "tool_use", id: "hidden", name: "ToolSearch", input: { query: "x" } },
        { type: "tool_use", id: "nameless" },
        { type: "text", text: " two" },
      ),
    ),
  ).toEqual([
    ["snapshot", "One two"],
    ["emit", expect.objectContaining({ requestId: "r", type: "tool", id: "bash" })],
    ["start"],
  ]);
  expect(
    receive(
      user([
        { type: "tool_result", tool_use_id: "hidden", content: "private" },
        { type: "tool_result", tool_use_id: "bash", content: [{ text: "a" }, {}, { text: "b" }] },
        { type: "tool_result", tool_use_id: "bash", content: "" },
        { type: "tool_result", tool_use_id: "bash", is_error: true },
        { type: "text", text: "x" },
      ]),
    ),
  ).toEqual(
    ["a\n\nb", "(done)", "(failed)"].map((output) => [
      "emit",
      { requestId: "r", type: "toolResult", id: "bash", output },
    ]),
  );
  expect(session.hiddenTools.size).toBe(0);
});

it("ignores a subagent's messages, plain user text, and other kinds of message", () => {
  const parent_tool_use_id = "task";
  expect(
    receive(
      { ...stream({ type: "message_start" }), parent_tool_use_id },
      { ...assistant({ type: "text", text: "x" }), parent_tool_use_id },
      { ...user([{ type: "tool_result", content: "x" }]), parent_tool_use_id },
      user("hello"),
      init,
    ),
  ).toEqual([]);
  expect(receive({ type: "assistant", message: {} })).toEqual([["snapshot", ""], ["start"]]);
});

it("ignores everything once the session is closed or idle", () => {
  session.closed = true;
  expect(receive(success)).toEqual([]);
  session.closed = false;
  session.turn = null;
  expect(receive(success)).toEqual([]);
});

it.each([
  [{ ...success, is_error: true, result: "Out of credits" }, "agent_error: Out of credits"],
  [{ ...success, is_error: true }, "agent_error"],
  [
    {
      subtype: "error_during_execution",
      errors: ["[ede_diagnostic] x", "one", "two"],
      result: "z",
    },
    "agent_error: one\ntwo",
  ],
  [
    { subtype: "error_during_execution", errors: ["[ede_diagnostic] x"], result: "z" },
    "agent_error: z",
  ],
  [{ subtype: "error_during_execution", errors: ["Request was ABORTED"] }, "cancelled"],
])("ends the turn on a failed result %#", (result, message) => {
  expect(receive({ type: "result", ...result })).toEqual([error(message), ["finish"]]);
});

it("ends an unsteered turn on success, whatever its terminal reason", () => {
  expect(receive({ ...success, terminal_reason: "aborted_tools" })).toEqual([done, ["finish"]]);
});

it("waits after a steered result for the steer's own answer", () => {
  session.turn!.steers = 2;
  expect(
    receive(
      { type: "result", subtype: "error", terminal_reason: "aborted_streaming" },
      { type: "result", subtype: "error", terminal_reason: "aborted_tools" },
      success,
      success,
    ),
  ).toEqual([]);
  expect(session.turn!.steers).toBe(0);
  expect(settleTimers.map((timer) => timer.stopped)).toEqual([true, false]);

  expect(receive(user([]))).toEqual([]);
  expect(settleTimers[1]!.stopped).toBe(false);
  expect(receive({ ...stream({ type: "message_stop" }), parent_tool_use_id: "task" })).toEqual([
    ["start"],
  ]);
  expect(settleTimers[1]!.stopped).toBe(true);
  expect(session.turn!.settle).toBeNull();
  expect(receive(success)).toEqual([done, ["finish"]]);
});

it("ends a steered turn when nothing more comes, or at once with the next result", () => {
  session.turn!.steers = 1;
  expect(receive(success)).toEqual([]);
  settleTimers[0]!.run();
  expect(log).toEqual([done, ["finish"]]);

  session.turn!.steers = 1;
  expect(receive(success, success)).toEqual([done, ["finish"]]);
  expect(settleTimers[1]!.stopped).toBe(true);
});

it("cancels the pending success when a steer fails before the next answer", () => {
  session.turn!.steers = 1;
  expect(receive(success, { type: "result", subtype: "error" })).toEqual([
    error("agent_error"),
    ["finish"],
  ]);
  expect(settleTimers[0]!.stopped).toBe(true);
});
