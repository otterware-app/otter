import type { ChatEvent } from "@otter/core/extension-kit";
import { beforeEach, expect, it } from "vite-plus/test";
import type { Ready } from "./http.ts";
import { newRun, newRuns, onRunEvent } from "./runs.ts";

let log: unknown[][];
let runs: ReturnType<typeof newRuns>;
let run: ReturnType<typeof newRun>;

beforeEach(() => {
  log = [];
  runs = newRuns("hermes-1");
  const emit = (event: ChatEvent) => void log.push(["emit", event]);
  run = newRun("r", "run", "session", {} as Ready, emit);
  const record =
    (name: string) =>
    (...args: unknown[]) =>
      void log.push([name, ...args]);
  Object.assign(run.text, {
    start: record("start"),
    append: record("append"),
    snapshot: record("snapshot"),
  });
});

const receive = (event: Record<string, unknown>) => {
  log = [];
  const end = onRunEvent(runs, run, event);
  return end ? [...log, ["end", end]] : log;
};
const emitted = (event: Record<string, unknown>) => ["emit", { requestId: "r", ...event }];
const ended = (event: Record<string, unknown>) => ["end", { requestId: "r", ...event }];

it("streams text, taking an interim reply whole unless it was streamed", () => {
  expect(receive({ event: "message.delta", delta: "Hi" })).toEqual([["append", "Hi"]]);
  expect(receive({ event: "message.delta" })).toEqual([["append", ""]]);
  expect(receive({ event: "message.interim", text: " Done \n" })).toEqual([
    ["snapshot", "Done"],
    ["start"],
  ]);
  expect(receive({ event: "message.interim", text: "x", already_streamed: true })).toEqual([
    ["start"],
  ]);
});

it("shows a tool and what came of it, with an id when Hermes names one", () => {
  const step = expect.objectContaining({ title: expect.any(String) });
  expect(receive({ event: "tool.started", tool: "terminal", tool_call_id: 7 })).toEqual([
    ["start"],
    emitted({ type: "tool", id: "7", step }),
  ]);
  expect(receive({ event: "tool.started", tool_name: "terminal", preview: "ls" })).toEqual([
    ["start"],
    emitted({ type: "tool", step }),
  ]);
  const result = (event: Record<string, unknown>) => receive(event)[0]![1];
  expect(result({ event: "tool.completed", tool_call_id: "7", preview: "a.ts" })).toEqual({
    requestId: "r",
    type: "toolResult",
    id: "7",
    output: "a.ts",
  });
  expect(result({ event: "tool.completed" })).toMatchObject({ output: "(done)" });
  expect(result({ event: "tool.completed", error: true })).toMatchObject({ output: "(failed)" });
  expect(result({ event: "tool.completed", error: "x" })).toMatchObject({ output: "(done)" });
  expect(result({ event: "tool.failed" })).toMatchObject({ output: "(failed)" });
});

it("asks for approvals with the choices Otter knows, and drops the one answered", () => {
  const ask = (request_id: string, more = {}) =>
    receive({ event: "approval.request", request_id, ...more });
  expect(ask("a", { command: "rm x", description: "Risky", choices: ["once", "later"] })).toEqual([
    emitted({
      type: "approval",
      approval: {
        id: "a",
        kind: "command",
        title: "Command approval",
        detail: "rm x",
        reason: "Risky",
        choices: ["once"],
      },
    }),
  ]);
  ask("b");
  ask("c");
  expect(ask("")).toEqual([]);
  expect(runs.pendingApprovals.get("b")).toMatchObject({
    requestId: "r",
    runId: "run",
    approval: { choices: ["once", "session", "always", "deny"] },
  });
  runs.pendingApprovals.set("other", { ...runs.pendingApprovals.get("b")!, requestId: "other" });

  expect(receive({ event: "approval.responded", request_id: "other" })).toEqual([]);
  expect(receive({ event: "approval.responded", request_id: "b" })).toEqual([
    emitted({ type: "approvalResolved", approvalId: "b" }),
  ]);
  expect(receive({ event: "approval.responded" })).toEqual([
    emitted({ type: "approvalResolved", approvalId: "a" }),
    emitted({ type: "approvalResolved", approvalId: "c" }),
  ]);
  expect([...runs.pendingApprovals.keys()]).toEqual(["other"]);
});

it("completes with the final reply, giving back a steer it never took", () => {
  const done = ended({ type: "done", responseId: null });
  expect(receive({ event: "run.completed", output: "Done ", pending_steer: "wait " })).toEqual([
    ["snapshot", "Done "],
    emitted({ type: "steerReturned", text: "wait " }),
    done,
  ]);
  expect(receive({ event: "run.completed", output: " ", pending_steer: " " })).toEqual([done]);
  expect(receive({ event: "run.completed", output: 1 })).toEqual([done]);
});

it.each([
  [{ event: "run.failed", error: "Broke" }, "agent_error: Broke"],
  [{ event: "run.failed", error: "", turn_exit_reason: "budget" }, "agent_error: budget"],
  [{ event: "run.failed" }, "agent_error"],
  [{ event: "run.cancelled" }, "cancelled"],
  [{ event: "run.interrupted" }, "agent_error: Hermes restarted before it finished this reply."],
])("says how a run ended: %j", (event, message) => {
  expect(receive(event)).toEqual([ended({ type: "error", message })]);
});

it.each([{}, { event: "run.started" }, { event: "toString" }])("ignores %j", (event) => {
  expect(receive(event)).toEqual([]);
});

it("settles only the prompt answered on another device", () => {
  receive({ event: "approval.request", prompt_id: "first", execution_generation: 1 });
  receive({ event: "approval.request", prompt_id: "second", execution_generation: 1 });
  expect(receive({ event: "approval.settled", prompt_id: "second" })).toEqual([
    emitted({ type: "approvalResolved", approvalId: "second" }),
  ]);
  expect([...runs.pendingApprovals.keys()]).toEqual(["first"]);
});

it("settles only the matching numeric approval, including zero", () => {
  receive({ event: "approval.request", request_id: 0 });
  receive({ event: "approval.request", request_id: 1 });
  expect(receive({ event: "approval.responded", request_id: 0 })).toEqual([
    emitted({ type: "approvalResolved", approvalId: "0" }),
  ]);
  expect([...runs.pendingApprovals.keys()]).toEqual(["1"]);
});
