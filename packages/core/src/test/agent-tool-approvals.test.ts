import * as Effect from "effect/Effect";
import type { AgentTool } from "@otter/runtime/tools";
import { describe, expect, it, vi, onTestFinished } from "vite-plus/test";
import { bindAccountEvents } from "@otter/runtime/account-copy";
import { followUiPreferences } from "@otter/runtime/modules";
import { gate } from "@otter/runtime/testing";
import type { ChatEvent } from "@otter/contracts/agent-provider";

const files = vi.hoisted(() => new Map<string, unknown>());

vi.mock("@otter/runtime/logger", () => ({ logger: { info: vi.fn() } }));
vi.mock("@otter/runtime/platform", () => {
  const host = { browser: { run: async () => "ok" } };
  return { platform: () => host };
});
vi.mock("@otter/runtime/json-file", () => ({
  readJson: (name: string) => Effect.sync(() => structuredClone(files.get(name) ?? null)),
  writeJson: (name: string, value: unknown) =>
    Effect.sync(() => void files.set(name, structuredClone(value))),
}));

const { runAgentTool, answerToolApproval } =
  await import("@otter/extension-agents/core/tools/index");
const { registerAgentTools } = await import("@otter/runtime/tools");
import browser from "@otter/extension-browser/core";
import { activateExtensions } from "@otter/runtime/extensions";
import { createRouter } from "@otter/runtime/ipc";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import { afterEach, beforeEach } from "vite-plus/test";
let scope: Scope.Closeable;
beforeEach(async () => {
  scope = Scope.makeUnsafe();
  await Effect.runPromise(Scope.provide(activateExtensions(createRouter(), [browser]), scope));
});
afterEach(() => Effect.runPromise(Scope.close(scope, Exit.void)));

const { setTurnChat } = await import("@otter/extension-agents/core/turn-chats");

/** A caller (a fresh one is what a restart leaves) in `chatId` that answers every approval with `answer`. */
function inChat(chatId: string, answer: "session" | "deny", mode = "approval-required") {
  const asked: string[] = [];
  const requestId = crypto.randomUUID();
  setTurnChat(requestId, chatId);
  const emit = (event: ChatEvent) => {
    if (event.type !== "approval") return;
    asked.push(event.approval.title);
    answerToolApproval(event.approval.id, answer);
  };
  return {
    asked,
    caller: {
      mode: () => Effect.succeed(mode as "approval-required" | "full-access"),
      turn: () => ({ requestId, emit }),
    },
  };
}

describe("tool approvals", () => {
  it("allows the whole browser for a chat, after a restart too, and only for that chat", async () => {
    const first = inChat("chat-1", "session");
    await Effect.runPromise(runAgentTool(first.caller, "browser_click", { tabId: 1, ref: "s1" }));
    await Effect.runPromise(runAgentTool(first.caller, "browser_type", { tabId: 1, text: "hi" }));
    expect(first.asked).toEqual(["Click in a page"]);

    const restarted = inChat("chat-1", "deny");
    const result = await Effect.runPromise(
      runAgentTool(restarted.caller, "browser_navigate", {
        tabId: 1,
        url: "https://example.com",
      }),
    );
    expect(result.isError).toBe(false);
    expect(restarted.asked).toEqual([]);

    const other = inChat("chat-2", "deny");
    expect(
      (await Effect.runPromise(runAgentTool(other.caller, "browser_open", { url: "https://a.b" })))
        .isError,
    ).toBe(true);
    expect(other.asked).toEqual(["Open a page"]);
  });

  it("keeps what two chats allow at once", async () => {
    const [a, b] = [inChat("chat-4", "session"), inChat("chat-5", "session")];
    await Promise.all([
      Effect.runPromise(runAgentTool(a.caller, "browser_open", { url: "https://a.b" })),
      Effect.runPromise(runAgentTool(b.caller, "browser_open", { url: "https://a.b" })),
    ]);
    for (const chatId of ["chat-4", "chat-5"]) {
      const again = inChat(chatId, "deny");
      expect(
        (
          await Effect.runPromise(
            runAgentTool(again.caller, "browser_open", { url: "https://a.b" }),
          )
        ).isError,
      ).toBe(false);
    }
  });

  it("asks nothing in full access", async () => {
    const chat = inChat("chat-3", "deny", "full-access");
    expect(
      (await Effect.runPromise(runAgentTool(chat.caller, "browser_open", { url: "https://a.b" })))
        .isError,
    ).toBe(false);
    expect(chat.asked).toEqual([]);
  });
});

it("remembers a chat's permissions only for the same account copy", async () => {
  const request = { url: "https://example.test" };
  bindAccountEvents("first");
  const a = inChat("shared", "session");
  await Effect.runPromise(runAgentTool(a.caller, "browser_open", request));
  expect(a.asked).toHaveLength(1);
  bindAccountEvents("second");
  const b = inChat("shared", "deny");
  expect((await Effect.runPromise(runAgentTool(b.caller, "browser_open", request))).isError).toBe(
    true,
  );
  expect(b.asked).toHaveLength(1);
  bindAccountEvents("first");
  const again = inChat("shared", "deny");
  expect(
    (await Effect.runPromise(runAgentTool(again.caller, "browser_open", request))).isError,
  ).toBe(false);
  expect(again.asked).toEqual([]);
  bindAccountEvents();
});

it("drops a queued change and a pending permission check when the login changes", async () => {
  bindAccountEvents("first");
  const { caller, asked } = inChat("outgoing", "session");
  const reading = gate();
  const finish = gate();
  caller.mode = () =>
    Effect.promise(async () => {
      reading.resolve();
      await finish.promise;
      return "approval-required" as const;
    });
  const request = { url: "https://example.test" };
  const check = Effect.runPromise(runAgentTool(caller, "browser_open", request));
  await reading.promise;
  const queued = Effect.runPromise(runAgentTool(caller, "browser_open", request));
  bindAccountEvents("second");
  finish.resolve();
  const results = await Promise.all([check, queued]);
  expect(results.every(({ isError }) => isError)).toBe(true);
  expect(asked).toEqual([]);
  bindAccountEvents();
});

function connectedTool() {
  const started: unknown[] = [];
  const committed: unknown[] = [];
  const tool: AgentTool = {
    name: "write_task",
    title: "Write task",
    description: "Test",
    input: { type: "object", properties: {} },
    approval: ({ connection }) => "tasks:" + String(connection),
    run: ({ connection }, ctx) =>
      Effect.gen(function* () {
        started.push(connection);
        yield* ctx.confirm("Save this task?");
        committed.push(connection);
      }),
  };
  let remove = registerAgentTools([tool], () => true);
  onTestFinished(() => remove());
  return {
    started,
    committed,
    replace() {
      remove();
      remove = registerAgentTools([{ ...tool }], () => true);
    },
  };
}

it("allows only the approved connection in a chat", async () => {
  const { committed } = connectedTool();
  const a = inChat("per-connection", "session");
  await Effect.runPromise(runAgentTool(a.caller, "write_task", { connection: "one" }));
  const b = inChat("per-connection", "deny");
  expect(
    (await Effect.runPromise(runAgentTool(b.caller, "write_task", { connection: "one" }))).isError,
  ).toBe(false);
  expect(
    (await Effect.runPromise(runAgentTool(b.caller, "write_task", { connection: "two" }))).isError,
  ).toBe(true);
  expect(b.asked).toEqual(["Write task"]);
  expect(committed).toEqual(["one", "one"]);
});

it("retires queued and pending tools when the same name is registered again", async () => {
  const { started, committed, replace } = connectedTool();
  const question = gate();
  const requestId = crypto.randomUUID();
  setTurnChat(requestId, "retired-tool");
  let approvalId = "";
  const caller = {
    mode: () => "approval-required" as const,
    turn: () => ({
      requestId,
      emit: (event: ChatEvent) => {
        if (event.type === "approval") {
          approvalId = event.approval.id;
          question.resolve();
        }
      },
    }),
  };
  const pending = Effect.runPromise(runAgentTool(caller, "write_task", { connection: "one" }));
  await question.promise;
  const queued = Effect.runPromise(runAgentTool(caller, "write_task", { connection: "two" }));
  replace();
  expect(answerToolApproval(approvalId, "session")).toBe(false);
  const responses = await Promise.all([pending, queued]);
  for (const result of responses)
    expect(result).toMatchObject({ isError: true, text: "This tool is no longer available." });
  expect(started).toEqual(["one"]);
  expect(committed).toEqual([]);
  const again = inChat("retired-tool", "deny");
  expect(
    (await Effect.runPromise(runAgentTool(again.caller, "write_task", { connection: "one" })))
      .isError,
  ).toBe(true);
  expect(again.asked).toEqual(["Write task"]);
});

it("a package restart invalidates both a queued write and an unanswered approval", async () => {
  const question = gate();
  const requestId = crypto.randomUUID();
  let approvalId = "";
  const caller = {
    mode: () => "approval-required" as const,
    turn: () => ({
      requestId,
      emit: (event: ChatEvent) => {
        if (event.type === "approval") {
          approvalId = event.approval.id;
          question.resolve();
        }
      },
    }),
  };
  const submit = () =>
    Effect.runPromise(runAgentTool(caller, "browser_open", { url: "https://example.test" }));
  const pending = submit();
  await question.promise;
  const queued = submit();
  followUiPreferences({ "otter:modules": JSON.stringify({ "extension:browser": false }) });
  followUiPreferences({});
  expect(answerToolApproval(approvalId, "session", requestId)).toBe(false);
  for (const result of await Promise.all([pending, queued]))
    expect(result).toMatchObject({ isError: true, text: "This tool is no longer available." });
});
