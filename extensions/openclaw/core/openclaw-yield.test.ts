import * as Effect from "effect/Effect";
import { testClock, setTestHost, type Platform } from "@otter/core/testing";
import type { AgentRun, ChatEvent } from "@otter/core/extension-kit";
import type { WatchedSession } from "@otter/contracts/agent-model";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { OpenClawSettings } from "./settings.ts";
import { testAgent } from "./test-agent.ts";

const fixture = vi.hoisted(() => ({
  request: vi.fn(),
  onEvent: (_event: { event: string; payload: unknown }) => {},
}));
setTestHost({
  kind: "desktop",
  appVersion: "test",
  log: () => {},
  onResume: () => () => {},
} as unknown as Platform);
vi.mock("@openclaw/gateway-client/browser", () => ({
  GatewayProtocolRequestError: class extends Error {},
  GatewayBrowserDeviceAuthLifecycle: class {
    buildPlan = vi.fn();
    acceptHello = vi.fn();
  },
  GatewayProtocolClient: class {
    constructor(
      private options: { onHello: (hello: object) => void; onEvent: typeof fixture.onEvent },
    ) {}
    start() {
      fixture.onEvent = this.options.onEvent;
      this.options.onHello({});
    }
    stop() {}
    request = fixture.request;
  },
}));
const { createOpenClaw, agentRunsSince, lastShownRun, scheduleText, turnRows, waitingOnYield } =
  await import("./openclaw.ts");
const settings = { url: "wss://gateway.test" } as OpenClawSettings;
let openclaw = createOpenClaw(testAgent());
afterEach(() => {
  openclaw.shutdown();
  openclaw = createOpenClaw(testAgent());
  fixture.request.mockReset();
});

const sent = {
  role: "user",
  content: "Watch the checks",
  __openclaw: { idempotencyKey: "req-1:user" },
};
const row = (runId: string, content: unknown[], extra: object = {}) => ({
  role: "assistant",
  content,
  __openclaw: { runId, ...extra },
});
const yieldCall = row("req-1", [
  { type: "toolCall", id: "y-1", name: "sessions_yield", arguments: {} },
]);
const yieldResult = {
  role: "toolResult",
  toolCallId: "y-1",
  toolName: "sessions_yield",
  content: [{ type: "text", text: '{\n  "status": "yielded"\n}' }],
  __openclaw: { runId: "req-1" },
};

let history: () => unknown = () => ({ messages: [], sessionInfo: {} });
function gateway(extra: (method: string, params: unknown) => unknown = () => undefined) {
  fixture.request.mockImplementation(async (method: string, params: unknown) => {
    const answer = extra(method, params);
    if (answer !== undefined) return answer;
    if (method === "chat.history") return history();
    if (method === "chat.send") return { runId: "req-1" };
    if (method === "question.list") return { questions: [] };
    return {};
  });
}

const event = (name: string, payload: object) =>
  fixture.onEvent({ event: name, payload: { sessionKey: "s", ...payload } });
const lifecycleStart = (runId: string) =>
  event("agent", { runId, stream: "lifecycle", data: { phase: "start" } });
const say = (runId: string, itemId: string, text: string) =>
  event("agent", { runId, stream: "assistant", data: { itemId, text, delta: text } });

function send() {
  const events: ChatEvent[] = [];
  const ended = Effect.runPromise(
    openclaw.sendTurn(
      { requestId: "req-1", input: "Watch the checks", sessionId: "s" },
      settings,
      (e) => events.push(e),
    ),
  );
  return { events, ended };
}

const settled = (events: ChatEvent[]) =>
  events.some((e) => e.type === "done" || e.type === "error");
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

it("reads the other chats when one has null for its messages", async () => {
  const read: unknown[] = [];
  gateway((method, params) => {
    if (method === "sessions.list")
      return { sessions: ["s", "t"].map((key) => ({ key, updatedAt: Date.now() })) };
    if (method !== "chat.history") return undefined;
    read.push((params as { sessionKey: string }).sessionKey);
    return { messages: null };
  });
  openclaw.watch!(
    settings,
    [
      { id: "s", since: 0 },
      { id: "t", since: 0 },
    ],
    () => {},
  );
  await vi.waitFor(() => expect(read).toEqual(["s", "t"]));
});

it("asks again to stop only the run it was stopping, though it yielded meanwhile", async () => {
  const aborts: unknown[] = [];
  let loseConnection = (_error: Error) => {};
  gateway((method, params) => {
    if (method !== "chat.abort") return undefined;
    aborts.push(params);
    return aborts.length > 1
      ? {}
      : new Promise((_, reject) => {
          loseConnection = reject;
        });
  });
  const { events, ended } = send();
  await vi.waitFor(() =>
    expect(fixture.request).toHaveBeenCalledWith("question.list", expect.anything(), {
      signal: expect.any(AbortSignal),
    }),
  );
  openclaw.cancel("req-1");
  event("chat", { runId: "req-1", state: "final", yielded: true, message: { content: "" } });
  loseConnection(new Error("closed"));
  await ended;
  await vi.waitFor(() => expect(aborts).toHaveLength(2), { timeout: 5000 });
  expect(aborts[1]).toEqual({ sessionKey: "s", runId: "req-1" });
  expect(events.at(-1)).toMatchObject({ type: "error", message: "cancelled" });
});

it("ignores streams, states and approvals it doesn't know, whatever their name", async () => {
  gateway();
  const { events, ended } = send();
  await vi.waitFor(() =>
    expect(fixture.request).toHaveBeenCalledWith("question.list", expect.anything(), {
      signal: expect.any(AbortSignal),
    }),
  );
  await tick();
  const before = events.length;
  for (const name of ["__proto__", "constructor"]) {
    event("agent", { runId: "req-1", stream: name, data: {} });
    event("chat", { runId: "req-1", state: name });
    event(name, { runId: "req-1" });
    event("session.approval", {
      phase: "pending",
      approval: { id: name, status: "pending", presentation: { kind: name } },
    });
  }
  await tick();
  expect(events).toHaveLength(before);
  openclaw.cancel("req-1");
  event("chat", { runId: "req-1", state: "aborted" });
  await ended;
});

describe("an OpenClaw turn that hands off with sessions_yield", () => {
  it("waits for the run its completion starts, and shows that run's reply in the same turn", async () => {
    gateway();
    const { events, ended } = send();
    await vi.waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "chat.send",
        expect.anything(),
        expect.anything(),
      ),
    );
    say("req-1", "i-1", "Watching the checks.");
    event("agent", {
      runId: "req-1",
      stream: "tool",
      data: { phase: "start", name: "sessions_yield", toolCallId: "y-1" },
    });
    event("agent", {
      runId: "req-1",
      stream: "tool",
      data: {
        phase: "result",
        name: "sessions_yield",
        toolCallId: "y-1",
        result: { content: [{ type: "text", text: '{"status":"yielded"}' }] },
      },
    });
    event("chat", { runId: "req-1", state: "final", yielded: true });
    await tick();
    expect(settled(events)).toBe(false);

    lifecycleStart("announce:1");
    say("announce:1", "i-2", "All checks passed.");
    event("chat", { runId: "announce:1", state: "final" });
    await ended;

    expect(events.filter((e) => e.type === "tool")).toEqual([]);
    expect(events.filter((e) => e.type === "delta").map((e) => e.text)).toEqual([
      "Watching the checks.",
      "All checks passed.",
    ]);
    const ids = events.flatMap((e) => (e.type === "delta" ? [e.id] : []));
    expect(new Set(ids).size).toBe(2);
    expect(events.at(-1)).toEqual({ requestId: "req-1", type: "done", responseId: null });
  });

  it("says what it waits on, and that it works again once its continuation starts", async () => {
    gateway();
    const { events, ended } = send();
    await vi.waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "chat.send",
        expect.anything(),
        expect.anything(),
      ),
    );
    event("agent", {
      runId: "req-1",
      stream: "tool",
      data: {
        phase: "start",
        name: "sessions_spawn",
        toolCallId: "sp-1",
        args: { label: "Research pricing" },
      },
    });
    event("chat", { runId: "req-1", state: "final", yielded: true });
    lifecycleStart("announce:1");
    event("chat", { runId: "announce:1", state: "final" });
    await ended;
    expect(events.filter((e) => e.type === "waiting")).toEqual([
      { requestId: "req-1", type: "waiting", subagents: ["Research pricing"] },
      { requestId: "req-1", type: "waiting", subagents: null },
    ]);
  });

  it("waits on the subagents its run started, picked up from the session's rows", async () => {
    history = () => ({
      messages: [
        sent,
        row("req-1", [
          { type: "toolCall", id: "sp-1", name: "sessions_spawn", arguments: { label: "Docs" } },
          { type: "toolCall", id: "sp-2", name: "sessions_spawn", arguments: {} },
        ]),
        yieldCall,
        yieldResult,
      ],
      sessionInfo: { activeRunIds: [] },
    });
    gateway();
    const events: ChatEvent[] = [];
    void Effect.runPromise(
      openclaw.resume!({ requestId: "req-1", sessionId: "s" }, settings, (e) => events.push(e)),
    );
    await vi.waitFor(() =>
      expect(events.find((e) => e.type === "waiting")).toEqual({
        requestId: "req-1",
        type: "waiting",
        subagents: ["Docs", null],
      }),
    );
    openclaw.cancel("req-1");
  });

  it("doesn't take a message sent meanwhile from another device for its continuation", async () => {
    gateway((method) => (method === "sessions.list" ? { sessions: [] } : undefined));
    openclaw.watch!(settings, [{ id: "s", since: 0 }], () => {});
    const { events, ended } = send();
    await vi.waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "chat.send",
        expect.anything(),
        expect.anything(),
      ),
    );
    event("chat", { runId: "req-1", state: "final", yielded: true });
    event("session.message", {
      message: { role: "user", content: "hi", __openclaw: { idempotencyKey: "elsewhere:user" } },
    });
    lifecycleStart("elsewhere");
    say("elsewhere", "i-x", "Their reply.");
    lifecycleStart("announce:1");
    say("announce:1", "i-2", "All checks passed.");
    event("chat", { runId: "announce:1", state: "final" });
    await ended;
    expect(events.filter((e) => e.type === "delta").map((e) => e.text)).toEqual([
      "All checks passed.",
    ]);
  });

  it("ends when a run finishes without yielding, and ignores other runs then", async () => {
    gateway();
    const { events, ended } = send();
    await vi.waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "chat.send",
        expect.anything(),
        expect.anything(),
      ),
    );
    lifecycleStart("other");
    say("other", "i-x", "Not this turn's.");
    event("chat", { runId: "req-1", state: "final" });
    await ended;
    expect(events.filter((e) => e.type === "delta")).toEqual([]);
  });

  it("ends when a message is sent while it waits: that message is a turn of its own", async () => {
    gateway();
    const { events, ended } = send();
    await vi.waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "chat.send",
        expect.anything(),
        expect.anything(),
      ),
    );
    event("chat", { runId: "req-1", state: "final", yielded: true });
    expect(await Effect.runPromise(openclaw.steer("req-1", "and the docs?"))).toBe(false);
    await ended;
    expect(events.at(-1)).toEqual({ requestId: "req-1", type: "done", responseId: null });
  });

  it("keeps a steer its own when the run yields before the steer's send comes back", async () => {
    let answer: (value: unknown) => void = () => {};
    let steerKey = "";
    gateway((method, params) => {
      if (method === "sessions.list") return { sessions: [] };
      const p = params as { queueMode?: string; idempotencyKey?: string };
      if (method !== "chat.send" || p.queueMode !== "steer") return undefined;
      steerKey = p.idempotencyKey ?? "";
      return new Promise((resolve) => (answer = resolve));
    });
    openclaw.watch!(settings, [{ id: "s", since: 0 }], () => {});
    const { events, ended } = send();
    await vi.waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "chat.send",
        expect.anything(),
        expect.anything(),
      ),
    );
    const steered = Effect.runPromise(openclaw.steer("req-1", "and the docs?"));
    await vi.waitFor(() => expect(steerKey).not.toBe(""));
    event("chat", { runId: "req-1", state: "final", yielded: true });
    event("session.message", {
      message: {
        role: "user",
        content: "and the docs?",
        __openclaw: { idempotencyKey: `${steerKey}:user` },
      },
    });
    await tick();
    expect(settled(events)).toBe(false);
    answer({ runId: steerKey });
    expect(await steered).toBe(true);
    event("chat", { runId: steerKey, state: "final" });
    await ended;
    expect(events.at(-1)).toEqual({ requestId: "req-1", type: "done", responseId: null });
  });

  it("ends when a message is sent from another device while it waits", async () => {
    gateway((method) => (method === "sessions.list" ? { sessions: [] } : undefined));
    const started: AgentRun[] = [];
    openclaw.watch!(settings, [{ id: "s", since: 0 }], (run) => started.push(run));
    const { events, ended } = send();
    await vi.waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "chat.send",
        expect.anything(),
        expect.anything(),
      ),
    );
    event("chat", { runId: "req-1", state: "final", yielded: true });
    event("session.message", {
      message: { role: "user", content: "hi", __openclaw: { idempotencyKey: "phone:user" } },
    });
    await ended;
    expect(events.at(-1)).toEqual({ requestId: "req-1", type: "done", responseId: null });
    lifecycleStart("phone");
    lifecycleStart("announce:5");
    expect(started).toEqual([{ sessionId: "s", requestId: "run:announce:5" }]);
  });

  it("stops waiting when asked to", async () => {
    gateway();
    const { events, ended } = send();
    await vi.waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "chat.send",
        expect.anything(),
        expect.anything(),
      ),
    );
    event("chat", { runId: "req-1", state: "final", yielded: true });
    openclaw.cancel("req-1");
    await ended;
    expect(fixture.request).toHaveBeenCalledWith(
      "chat.abort",
      { sessionKey: "s" },
      { signal: expect.any(AbortSignal) },
    );
    expect(events.at(-1)).toEqual({ requestId: "req-1", type: "error", message: "cancelled" });
  });

  it("is still waiting when picked up again after the app quit, and follows the continuation", async () => {
    history = () => ({
      messages: [sent, yieldCall, yieldResult, row("req-1", [{ type: "text", text: "" }])],
      sessionInfo: { hasActiveRun: false, activeRunIds: [] },
    });
    gateway();
    const events: ChatEvent[] = [];
    const ended = Effect.runPromise(
      openclaw.resume!({ requestId: "req-1", sessionId: "s" }, settings, (e) => events.push(e)),
    );
    await vi.waitFor(() => expect(events.map((e) => e.type)).toEqual(["transcript", "waiting"]));
    expect(events[0]).toMatchObject({ messages: [] });
    expect(events[1]).toMatchObject({ subagents: [] });
    lifecycleStart("announce:1");
    say("announce:1", "i-2", "All checks passed.");
    const before = history();
    history = () => ({
      ...(before as object),
      messages: [
        ...(before as { messages: object[] }).messages,
        row("announce:1", [{ type: "text", text: "All checks passed." }]),
      ],
    });
    event("chat", { runId: "announce:1", state: "final" });
    await ended;
    expect(events.map((e) => e.type)).toEqual([
      "transcript",
      "waiting",
      "waiting",
      "delta",
      "transcript",
      "done",
    ]);
    expect(events[2]).toMatchObject({ subagents: null });
    expect(events[4]).toMatchObject({
      messages: [{ role: "assistant", text: "All checks passed." }],
    });
  });
});

describe("a turn picked up again", () => {
  it("follows a continuation that's already writing", async () => {
    history = () => ({
      messages: [
        sent,
        yieldCall,
        yieldResult,
        row("announce:1", [{ type: "text", text: "Halfway" }]),
      ],
      sessionInfo: { activeRunIds: ["announce:1"] },
    });
    gateway();
    const events: ChatEvent[] = [];
    const ended = Effect.runPromise(
      openclaw.resume!({ requestId: "req-1", sessionId: "s" }, settings, (e) => events.push(e)),
    );
    await vi.waitFor(() => expect(events.map((e) => e.type)).toEqual(["transcript"]));
    event("chat", { runId: "announce:1", state: "final" });
    await ended;
    expect(events.at(-1)).toEqual({ requestId: "req-1", type: "done", responseId: null });
  });

  it("ends at a yield when a message is sent after it", () => {
    const later = { role: "user", content: "and?", __openclaw: { idempotencyKey: "req-2:user" } };
    const rows = [
      sent,
      yieldCall,
      yieldResult,
      later,
      row("req-2", [{ type: "text", text: "Sure." }]),
    ];
    expect(turnRows(rows, "req-1", "req-1")).toEqual([yieldCall, yieldResult]);
  });

  it("is over when a message was sent after its yield, even if the continuation came later", async () => {
    const later = { role: "user", content: "and?", __openclaw: { idempotencyKey: "req-2:user" } };
    history = () => ({
      messages: [
        sent,
        yieldCall,
        yieldResult,
        later,
        row("req-2", [{ type: "text", text: "Sure." }]),
        row("announce:1", [{ type: "text", text: "Checks passed." }]),
      ],
      sessionInfo: { activeRunIds: [] },
    });
    gateway();
    const events: ChatEvent[] = [];
    await Effect.runPromise(
      openclaw.resume!({ requestId: "req-1", sessionId: "s" }, settings, (e) => events.push(e)),
    );
    expect(events.at(-1)).toEqual({ requestId: "req-1", type: "done", responseId: null });
  });

  it("is its own run, its continuation and its steers, not a wake that came after", () => {
    const steer = {
      role: "user",
      content: "also this",
      __openclaw: { idempotencyKey: "steer-1:user" },
    };
    const rows = [
      sent,
      row("req-1", [{ type: "text", text: "First." }]),
      steer,
      row("steer-1", [{ type: "text", text: "Also done." }]),
      row("wake-1", [{ type: "text", text: "A wake." }]),
    ];
    expect(turnRows(rows, "req-1", "req-1")?.map((m) => m.__openclaw)).toEqual([
      { runId: "req-1" },
      steer.__openclaw,
      { runId: "steer-1" },
    ]);
  });
});

describe("an OpenClaw turn's steps", () => {
  it("show the tool's output, and steps whose result never came are read from the transcript", async () => {
    history = () => ({
      messages: [
        sent,
        row("req-1", [
          { type: "toolCall", id: "c-1", name: "exec", arguments: { command: "date" } },
          {
            type: "toolCall",
            id: "c-2",
            name: "exec",
            arguments: { command: "gh pr checks 268 --watch" },
          },
        ]),
        { role: "toolResult", toolCallId: "c-1", toolName: "exec", content: "Thu Nov 5" },
        { role: "toolResult", toolCallId: "c-2", toolName: "exec", content: "All checks passed" },
        row("req-1", [{ type: "text", text: "Done." }]),
      ],
      sessionInfo: { activeRunIds: [] },
    });
    gateway();
    const { events, ended } = send();
    await vi.waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "chat.send",
        expect.anything(),
        expect.anything(),
      ),
    );
    const tool = (data: object) => event("agent", { runId: "req-1", stream: "tool", data });
    tool({ phase: "start", name: "exec", toolCallId: "c-1", args: { command: "date" } });
    tool({
      phase: "result",
      name: "exec",
      toolCallId: "c-1",
      result: { content: [{ type: "text", text: "Thu Nov 5\n" }] },
    });
    event("agent", {
      runId: "req-1",
      stream: "item",
      data: { kind: "tool", phase: "end", toolCallId: "c-1", status: "completed" },
    });
    tool({
      phase: "start",
      name: "exec",
      toolCallId: "c-2",
      args: { command: "gh pr checks 268 --watch" },
    });
    tool({
      phase: "start",
      name: "executor__search",
      toolCallId: "c-3",
      args: { query: "retrieveIssue" },
    });
    tool({ phase: "result", name: "executor__search", toolCallId: "c-3" });
    event("chat", { runId: "req-1", state: "final" });
    await ended;
    expect(events.filter((e) => e.type === "toolResult")).toEqual([
      { requestId: "req-1", type: "toolResult", id: "c-1", output: "Thu Nov 5" },
      { requestId: "req-1", type: "toolResult", id: "c-3", output: "(done)" },
    ]);
    expect(events.at(-2)).toMatchObject({
      type: "transcript",
      messages: expect.arrayContaining([
        { role: "tool", text: "All checks passed", toolName: "exec" },
      ]),
    });
  });
});

describe("runs the agent starts on its own", () => {
  it("are reported for watched chats with no turn going, once each", async () => {
    gateway((method) => (method === "sessions.list" ? { sessions: [] } : undefined));
    const started: AgentRun[] = [];
    openclaw.watch!(settings, [{ id: "s", since: 0 }], (run) => started.push(run));
    await vi.waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "sessions.subscribe",
        {},
        { signal: expect.any(AbortSignal) },
      ),
    );
    lifecycleStart("wake-1");
    lifecycleStart("wake-1");
    fixture.onEvent({
      event: "agent",
      payload: {
        sessionKey: "unwatched",
        runId: "wake-2",
        stream: "lifecycle",
        data: { phase: "start" },
      },
    });
    expect(started).toEqual([{ sessionId: "s", requestId: "run:wake-1" }]);

    // Sent from another device, and the continuation of a run that yielded there: theirs.
    event("session.message", {
      message: { role: "user", content: "hi", __openclaw: { idempotencyKey: "elsewhere:user" } },
    });
    lifecycleStart("elsewhere");
    event("chat", { runId: "elsewhere", state: "final", yielded: true });
    lifecycleStart("announce:9");
    lifecycleStart("wake-3");
    expect(started.map((r) => r.requestId)).toEqual(["run:wake-1", "run:wake-3"]);

    // A message sent while a run waits on a yield: the wake after it is still the agent's own.
    event("chat", { runId: "wake-3", state: "final", yielded: true });
    event("session.message", {
      message: { role: "user", content: "and?", __openclaw: { idempotencyKey: "steer-9:user" } },
    });
    lifecycleStart("steer-9");
    lifecycleStart("wake-5");
    expect(started.map((r) => r.requestId)).toEqual(["run:wake-1", "run:wake-3", "run:wake-5"]);
  });

  it("are caught up on in a chat whose turn was picked up again, once that turn ends", async () => {
    const wake = row("wake-7", [{ type: "text", text: "Done while you were away." }], {
      recordTimestampMs: 5,
    });
    history = () => ({ messages: [sent, row("req-1", [{ type: "text", text: "Ok." }]), wake] });
    gateway((method) =>
      method === "sessions.list" ? { sessions: [{ key: "s", lastActivityAt: 5 }] } : undefined,
    );
    const started: AgentRun[] = [];
    openclaw.watch!(settings, [{ id: "s", since: Number.MAX_SAFE_INTEGER }], (run) =>
      started.push(run),
    );
    await vi.waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "sessions.list",
        { limit: 200 },
        { signal: expect.any(AbortSignal) },
      ),
    );
    await tick();
    expect(started).toEqual([]);
    // The resumed turn ended now, long after the wake.
    openclaw.watch!(settings, [{ id: "s", since: Date.now() }], (run) => started.push(run));
    await vi.waitFor(() => expect(started).toEqual([{ sessionId: "s", requestId: "run:wake-7" }]));
  });

  it("are followed from their first row, and a silent one just ends", async () => {
    history = () => ({
      messages: [
        sent,
        row("req-1", [{ type: "text", text: "Watching." }]),
        row("wake-1", [{ type: "text", text: "Checks passed." }]),
      ],
      sessionInfo: { activeRunIds: [] },
    });
    gateway();
    const events: ChatEvent[] = [];
    await Effect.runPromise(
      openclaw.resume!({ requestId: "run:wake-1", sessionId: "s" }, settings, (e) =>
        events.push(e),
      ),
    );
    expect(events).toEqual([
      {
        requestId: "run:wake-1",
        type: "transcript",
        messages: [{ role: "assistant", text: "Checks passed." }],
      },
      { requestId: "run:wake-1", type: "done", responseId: null },
    ]);
    events.length = 0;
    await Effect.runPromise(
      openclaw.resume!({ requestId: "run:quiet", sessionId: "s" }, settings, (e) => events.push(e)),
    );
    expect(events).toEqual([{ requestId: "run:quiet", type: "done", responseId: null }]);
  });

  it("are caught up on past what was said in a call, which isn't any run's", () => {
    const at = (ms: number) => ({ recordTimestampMs: ms });
    const said = (role: string, text: string, n: number) => ({
      role,
      content: [{ type: "text", text }],
      __openclaw: { id: `voice:call-1:${n}`, ...at(1_000 + n) },
    });
    const consult = row("talk-consult-1", [{ type: "text", text: "It's Thursday." }], at(1_005));
    const rows = [
      sent,
      row("req-1", [{ type: "text", text: "Watching." }], at(500)),
      said("user", "What day is it?", 1),
      said("assistant", "Let me check.", 2),
      consult,
      said("assistant", "It's Thursday.", 3),
    ];
    expect(agentRunsSince(rows, 0)).toEqual(["talk-consult-1"]);
    expect(turnRows(rows, "run:talk-consult-1", "talk-consult-1")).toEqual([consult]);
  });

  it("are caught up on: the runs after the last message, but not its own or what continued it", () => {
    const at = (ms: number) => ({ recordTimestampMs: ms });
    const rows = [
      sent,
      { ...yieldCall, __openclaw: { runId: "req-1", ...at(1_000) } },
      yieldResult,
      row("announce:1", [{ type: "text", text: "Continued." }], at(2_000)),
      row("wake-1", [{ type: "text", text: "Later." }], at(3_000)),
      row("wake-1", [{ type: "text", text: "More." }], at(3_100)),
      row("wake-2", [{ type: "text", text: "Even later." }], at(9_000)),
    ];
    expect(agentRunsSince(rows, 0)).toEqual(["wake-1", "wake-2"]);
    expect(agentRunsSince(rows, 5_000)).toEqual(["wake-2"]);
    const silent = row("wake-3", [{ type: "text", text: "" }], at(10_000));
    expect(agentRunsSince([...rows, silent], 5_000)).toEqual(["wake-2"]);
    // Going now: one with nothing to show yet, and one that hasn't written anything.
    expect(agentRunsSince([...rows, silent], 20_000, ["wake-3", "wake-4"])).toEqual([
      "wake-3",
      "wake-4",
    ]);
    // Not the last message's own run, nor the continuation of a yield.
    expect(agentRunsSince([sent], 0, ["req-1"])).toEqual([]);
    // The message's run wrote nothing (it failed): the run after it is still the agent's own.
    expect(
      agentRunsSince([sent, row("wake-8", [{ type: "text", text: "Hi." }], at(1))], 0),
    ).toEqual(["wake-8"]);
    // A run of its own that yielded before `since`, whose continuation is going now.
    const own = [
      sent,
      row("req-1", [{ type: "text", text: "Ok." }], at(1)),
      { ...yieldCall, __openclaw: { runId: "wake-9", ...at(2) } },
      { ...yieldResult, __openclaw: { runId: "wake-9" } },
      row("announce:9", [{ type: "toolCall", id: "t", name: "exec", arguments: {} }], at(9)),
    ];
    expect(agentRunsSince(own, 5, ["announce:9"])).toEqual(["wake-9"]);
    expect(
      agentRunsSince([sent, { ...yieldCall, __openclaw: { runId: "req-1" } }, yieldResult], 0, [
        "announce:1",
      ]),
    ).toEqual([]);
    expect(
      agentRunsSince([...rows, { ...sent, __openclaw: { idempotencyKey: "req-2:user" } }], 0),
    ).toEqual([]);
  });

  it("show only their own run and its continuations", async () => {
    history = () => ({
      messages: [
        sent,
        row("req-1", [{ type: "text", text: "Watching." }]),
        row("wake-1", [{ type: "toolCall", id: "y-2", name: "sessions_yield", arguments: {} }]),
        { ...yieldResult, toolCallId: "y-2", __openclaw: { runId: "wake-1" } },
        row("announce:2", [{ type: "text", text: "Subagent says hi." }]),
        row("wake-2", [{ type: "text", text: "Unrelated." }]),
      ],
      sessionInfo: { activeRunIds: [] },
    });
    gateway();
    const events: ChatEvent[] = [];
    await Effect.runPromise(
      openclaw.resume!({ requestId: "run:wake-1", sessionId: "s" }, settings, (e) =>
        events.push(e),
      ),
    );
    expect(events[0]).toEqual({
      requestId: "run:wake-1",
      type: "transcript",
      messages: [{ role: "assistant", text: "Subagent says hi." }],
    });
  });
});

describe("lastShownRun", () => {
  it("is the last run or delivery with something to show, its own message's included", () => {
    const delivery = {
      role: "assistant",
      content: [{ type: "text", text: "Daily summary." }],
      model: "automation-result",
      __openclaw: { id: "d-1", recordTimestampMs: 1 },
    };
    const reply = row("req-1", [{ type: "text", text: "Done." }]);
    const silent = row("wake-1", []);
    expect(lastShownRun([delivery, sent, reply])).toBe("req-1");
    expect(lastShownRun([sent, reply, delivery, silent])).toBe("delivery:d-1");
    expect(lastShownRun([sent])).toBeUndefined();
  });

  it("passes over a run still going", () => {
    const reply = row("req-1", [{ type: "text", text: "Done." }]);
    const wake = row("wake-1", [
      { type: "toolCall", id: "c-1", name: "exec", arguments: { command: "date" } },
    ]);
    expect(lastShownRun([sent, reply, wake])).toBe("wake-1");
    expect(lastShownRun([sent, reply, wake], { active: ["wake-1"] })).toBe("req-1");
  });
});

describe("waitingOnYield", () => {
  it("is true only while nothing has come after an accepted yield", () => {
    expect(waitingOnYield([sent, yieldCall, yieldResult])).toBe(true);
    expect(
      waitingOnYield([
        sent,
        yieldCall,
        yieldResult,
        row("announce:1", [{ type: "text", text: "Done." }]),
      ]),
    ).toBe(false);
    const nothing = {
      ...yieldResult,
      content: [{ type: "text", text: '{"status":"nothing_pending"}' }],
    };
    expect(waitingOnYield([sent, yieldCall, nothing])).toBe(false);
  });
});

describe("what an agent delivers to Otter", () => {
  const delivered = (id: string, text: string, at: number, model = "automation-result") => ({
    role: "assistant",
    content: [{ type: "text", text }],
    model,
    __openclaw: { id, recordTimestampMs: at },
  });

  it("is a turn of its own for each delivery, after the last message sent", () => {
    const rows = [
      delivered("d-1", "Waiting on your approval: move 2 emails to Junk.", 10),
      sent,
      row("req-1", [{ type: "text", text: "Moved." }]),
      delivered("d-2", "Daily summary.", 30, "delivery-mirror"),
      delivered("d-3", "Checks passed.", 40),
    ];
    expect(agentRunsSince(rows, 0)).toEqual(["delivery:d-2", "delivery:d-3"]);
    expect(agentRunsSince(rows, 35)).toEqual(["delivery:d-3"]);
    expect(turnRows(rows, "run:delivery:d-2", "delivery:d-2")).toEqual([rows[3]]);
  });

  it("keeps a restart with its interrupted tool, separate from deliveries and later turns", () => {
    const tool = row("req-1", [{ type: "toolCall", name: "bash", id: "a" }]);
    const delivery = delivered("d", "News", 10);
    const resumed = row("second", [], { turnBoundary: true, continuation: { source: "restart" } });
    const answer = row("second", [{ type: "text", text: "Done." }]);
    const other = row("third", [{ type: "text", text: "Unrelated" }]);
    const rows = [sent, tool, delivery, resumed, answer, other];
    expect(turnRows(rows, "req-1", "req-1")).toEqual([tool, resumed, answer]);
    expect(agentRunsSince(rows, 0)).not.toContain("second");
  });

  it("doesn't come between a run that yielded and its continuation", () => {
    const delivery = delivered("d-1", "Daily summary.", 20);
    const continuation = row("announce:1", [{ type: "text", text: "Subagents done." }]);
    const rows = [sent, yieldCall, yieldResult, delivery, continuation];
    expect(turnRows(rows, "req-1", "req-1")).toEqual([yieldCall, yieldResult, continuation]);
    expect(turnRows(rows, "run:delivery:d-1", "delivery:d-1")).toEqual([delivery]);
    expect(agentRunsSince(rows, 0)).toEqual(["delivery:d-1"]);
    // Still waiting on the yield with a delivery after it: what starts next is the continuation.
    expect(agentRunsSince([sent, yieldCall, yieldResult, delivery], 0, ["announce:2"])).toEqual([
      "delivery:d-1",
    ]);
  });

  it("starts a chat named by the message for a session the gateway delivered to, with what's new, and catches up when told", async () => {
    const now = Date.now();
    let messages = [delivered("d-old", "Old news.", now - 2 * 24 * 60 * 60 * 1000)];
    gateway((method) => {
      if (method === "sessions.list")
        return {
          sessions: [
            { key: "agent:main:otter-mail:n-1", lastActivityAt: now },
            { key: "agent:main:main", lastActivityAt: now },
          ],
        };
      if (method === "agents.list")
        return { agents: [{ id: "main", identity: { name: "Rowan" } }] };
      if (method === "chat.history") return { messages };
      return undefined;
    });
    const started: AgentRun[] = [];
    openclaw.watch!(settings, [], (run) => started.push(run));
    await vi.waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "sessions.list",
        { limit: 200 },
        { signal: expect.any(AbortSignal) },
      ),
    );
    await tick();
    expect(started).toEqual([]);

    messages = [...messages, delivered("d-new", "Waiting on your approval.", now)];
    openclaw.delivered!(settings, "agent:main:otter-mail:n-1");
    await vi.waitFor(() =>
      expect(started).toEqual([
        {
          sessionId: "agent:main:otter-mail:n-1",
          requestId: "run:delivery:d-new",
          chat: { title: "Waiting on your approval." },
          deliveredAt: now,
          delivery: { kind: "message" },
        },
      ]),
    );
    expect(fixture.request).not.toHaveBeenCalledWith(
      "chat.history",
      {
        sessionKey: "agent:main:main",
        limit: 200,
      },
      { signal: expect.any(AbortSignal) },
    );

    // Once the chat exists it's watched like any other, from its last turn.
    openclaw.watch!(settings, [{ id: "agent:main:otter-mail:n-1", since: now }], (run) =>
      started.push(run),
    );
    messages = [...messages, delivered("d-next", "Done.", now + 1)];
    openclaw.delivered!(settings);
    await vi.waitFor(() =>
      expect(started.at(-1)).toEqual({
        sessionId: "agent:main:otter-mail:n-1",
        requestId: "run:delivery:d-next",
        deliveredAt: now + 1,
        delivery: { kind: "message" },
      }),
    );
  });

  const numbered = (seq: number, m: Record<string, unknown>) => ({
    ...m,
    __openclaw: { ...(m.__openclaw as object), seq },
  });

  it.each([
    { phase: "finished", active: false },
    { phase: "still running", active: true },
  ])(
    "keeps a $phase continuation part of the original turn after reopening",
    async ({ active }) => {
      const now = Date.now();
      const session = { key: "s", updatedAt: now, activeRunIds: active ? ["announce:1"] : [] };
      const updates = active
        ? [numbered(4, delivered("d-checkin", "A separate delivery.", now))]
        : [
            numbered(
              4,
              row("announce:1", [{ type: "text", text: "Checks passed." }], {
                recordTimestampMs: now,
              }),
            ),
            numbered(
              5,
              row("wake-1", [{ type: "text", text: "A separate update." }], {
                recordTimestampMs: now,
              }),
            ),
          ];
      gateway((method) => {
        if (method === "sessions.list") return { sessions: [session] };
        if (method === "chat.history")
          return {
            sessionId: "t-1",
            messages: [
              numbered(1, sent),
              numbered(2, yieldCall),
              numbered(3, yieldResult),
              ...updates,
            ],
          };
        return undefined;
      });
      const started: AgentRun[] = [];
      openclaw.watch!(settings, [{ id: "s", since: now, cursor: "t-1:3" }], (run) =>
        started.push(run),
      );
      const expected = active ? "run:delivery:d-checkin" : "run:wake-1";
      await vi.waitFor(() => expect(started.map((run) => run.requestId)).toEqual([expected]));
    },
  );

  it("reads a chat from where it was last read, and still shows a delivery missed before your next message", async () => {
    const now = Date.now();
    const reads: [string, string][] = [];
    gateway((method) => {
      if (method === "sessions.list") return { sessions: [{ key: "s", updatedAt: now }] };
      if (method === "chat.history")
        return {
          sessionId: "t-1",
          messages: [
            numbered(4, sent),
            numbered(5, row("req-1", [{ type: "text", text: "Scheduled." }])),
            // The check-in was missed; you've written in the chat since.
            numbered(6, delivered("d-checkin", "Did you sort out the contract?", now - 5000)),
            numbered(7, { ...sent, __openclaw: { idempotencyKey: "req-2:user" } }),
            numbered(8, row("req-2", [{ type: "text", text: "It ran at 10:00." }])),
          ],
        };
      return undefined;
    });
    const started: AgentRun[] = [];
    openclaw.watch!(
      settings,
      [{ id: "s", since: now, cursor: "t-1:5" }],
      (run) => started.push(run),
      (key, cursor) => reads.push([key, cursor]),
    );
    await vi.waitFor(() =>
      expect(started).toEqual([
        {
          sessionId: "s",
          requestId: "run:delivery:d-checkin",
          deliveredAt: now - 5000,
          delivery: { kind: "message" },
        },
      ]),
    );
    expect(reads).toEqual([["s", "t-1:8"]]);
  });

  it("reads all of a chat whose session was reset since", async () => {
    const now = Date.now();
    const reads: [string, string][] = [];
    gateway((method) => {
      if (method === "sessions.list") return { sessions: [{ key: "s", updatedAt: now }] };
      if (method === "chat.history")
        return {
          sessionId: "t-2",
          messages: [
            numbered(1, delivered("d-after", "Your brief.", now - 1000)),
            numbered(2, sent),
            numbered(3, row("req-1", [{ type: "text", text: "Thanks." }])),
          ],
        };
      return undefined;
    });
    const started: AgentRun[] = [];
    openclaw.watch!(
      settings,
      [{ id: "s", since: now - 60_000, cursor: "t-1:40" }],
      (run) => started.push(run),
      (key, cursor) => reads.push([key, cursor]),
    );
    await vi.waitFor(() => expect(reads).toEqual([["s", "t-2:3"]]));
    await vi.waitFor(() =>
      expect(started.map((run) => run.requestId)).toEqual(["run:delivery:d-after"]),
    );
  });

  it("catches a chat with no cursor yet up on what it missed today, before your later messages", async () => {
    const now = Date.now();
    const reads: [string, string][] = [];
    gateway((method) => {
      if (method === "sessions.list") return { sessions: [{ key: "s", updatedAt: now }] };
      if (method === "chat.history")
        return {
          sessionId: "t-1",
          messages: [
            numbered(1, delivered("d-old", "Last week's brief.", now - 3 * 24 * 60 * 60 * 1000)),
            numbered(2, delivered("d-today", "This morning's check-in.", now - 3 * 60 * 60 * 1000)),
            numbered(3, sent),
            numbered(4, row("req-1", [{ type: "text", text: "Done." }])),
          ],
        };
      return undefined;
    });
    const started: AgentRun[] = [];
    openclaw.watch!(
      settings,
      [{ id: "s", since: now - 1000 }],
      (run) => started.push(run),
      (key, cursor) => reads.push([key, cursor]),
    );
    await vi.waitFor(() => expect(reads).toEqual([["s", "t-1:4"]]));
    await vi.waitFor(() =>
      expect(started.map((run) => run.requestId)).toEqual(["run:delivery:d-today"]),
    );
  });

  it("still shows what was delivered while a turn of yours was going in the chat", async () => {
    const now = Date.now();
    gateway((method, params) => {
      if (method === "sessions.list") return { sessions: [{ key: "s", updatedAt: now }] };
      if (method === "chat.history" && (params as { limit?: number }).limit === 200)
        return {
          sessionId: "t-1",
          messages: [
            numbered(1, sent),
            numbered(2, delivered("d-during", "Your 10:00 check-in.", now - 1000)),
          ],
        };
      return undefined;
    });
    const { events, ended } = send();
    await vi.waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "chat.send",
        expect.anything(),
        expect.anything(),
      ),
    );
    const started: AgentRun[] = [];
    openclaw.watch!(settings, [{ id: "s", since: now, cursor: "t-1:0" }], (run) =>
      started.push(run),
    );
    await vi.waitFor(() =>
      expect(started.map((run) => run.requestId)).toEqual(["run:delivery:d-during"]),
    );
    expect(settled(events)).toBe(false);
    event("chat", { runId: "req-1", state: "final" });
    await ended;
  });

  it("doesn't read a chat again that hasn't changed, nor show twice what it read", async () => {
    const now = Date.now();
    const reads: [string, string][] = [];
    gateway((method) => {
      if (method === "sessions.list") return { sessions: [{ key: "s", updatedAt: now }] };
      if (method === "chat.history")
        return {
          sessionId: "t-1",
          messages: [numbered(9, delivered("d-once", "Once.", now - 1000))],
        };
      return undefined;
    });
    const started: AgentRun[] = [];
    openclaw.watch!(
      settings,
      [{ id: "s", since: now - 60_000, cursor: "t-1:8" }],
      (run) => started.push(run),
      (key, cursor) => reads.push([key, cursor]),
    );
    await vi.waitFor(() => expect(started).toHaveLength(1));
    const histories = () =>
      fixture.request.mock.calls.filter(([method]) => method === "chat.history").length;
    const before = histories();
    event("sessions.changed", {});
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(histories()).toBe(before);
    expect(started).toHaveLength(1);
  });

  it("is caught up on in a watched chat when the gateway says it changed, with no pointer", async () => {
    const now = Date.now();
    let messages: unknown[] = [sent, row("req-1", [{ type: "text", text: "Scheduled." }])];
    let updatedAt = now - 1;
    gateway((method) => {
      // As the gateway keeps it: the result moves the session's updatedAt, not its lastActivityAt.
      if (method === "sessions.list")
        return { sessions: [{ key: "s", lastActivityAt: now - 1, updatedAt }] };
      if (method === "chat.history") return { messages };
      return undefined;
    });
    const started: AgentRun[] = [];
    openclaw.watch!(settings, [{ id: "s", since: now - 1 }], (run) => started.push(run));
    await vi.waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "sessions.list",
        { limit: 200 },
        { signal: expect.any(AbortSignal) },
      ),
    );
    await tick();
    expect(started).toEqual([]);

    // A scheduled job's result, kept in the chat when it had no channel to go to.
    messages = [...messages, delivered("d-changed", "ping from the 1-minute automation", now)];
    updatedAt = now;
    event("sessions.changed", {});
    await vi.waitFor(
      () =>
        expect(started).toEqual([
          {
            sessionId: "s",
            requestId: "run:delivery:d-changed",
            deliveredAt: now,
            delivery: { kind: "message" },
          },
        ]),
      { timeout: 3000 },
    );
  });

  it("starts a chat for a session it was delivered to that no chat has yet, named for its automation", async () => {
    const now = Date.now();
    const key = "agent:main:otter-mail:new-thread";
    gateway((method, params) => {
      if (method === "sessions.list") return { sessions: [{ key, lastActivityAt: now }] };
      if (method === "agents.list") return { agents: [{ id: "main" }] };
      if (method === "cron.get" && (params as { id: string }).id === "job-lease")
        return {
          name: "Lease reminders",
          schedule: { kind: "cron", expr: "0 9 * * 1", tz: "Europe/Berlin" },
        };
      if (method === "chat.history")
        return {
          messages: [
            {
              ...delivered("d-thread", "Renew the lease by Friday.", now),
              openclawAutomation: { kind: "cron", jobId: "job-lease" },
            },
          ],
        };
      return undefined;
    });
    const started: AgentRun[] = [];
    openclaw.watch!(settings, [], (run) => started.push(run));
    await vi.waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "sessions.list",
        { limit: 200 },
        { signal: expect.any(AbortSignal) },
      ),
    );
    await tick();
    expect(started).toEqual([]);

    openclaw.delivered!(settings, key);
    await vi.waitFor(() =>
      expect(started).toEqual([
        {
          sessionId: key,
          requestId: "run:delivery:d-thread",
          chat: {
            title: `Lease reminders · ${new Date(now).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}`,
          },
          deliveredAt: now,
          delivery: {
            kind: "automation",
            jobId: "job-lease",
            name: "Lease reminders",
            schedule: "0 9 * * 1 (Europe/Berlin)",
          },
        },
      ]),
    );
  });

  describe("a session a tapped push points at", () => {
    const now = Date.parse("2026-11-09T10:00:00Z");
    let time: Awaited<ReturnType<typeof testClock>>;
    beforeEach(async () => {
      time = await testClock();
      await time.run(time.clock.setTime(now));
      openclaw.shutdown();
      openclaw = time.sync(Effect.sync(() => createOpenClaw(testAgent())));
    });
    afterEach(() => time.close());
    const key = "agent:main:otter-mail:far";
    const others = Array.from({ length: 200 }, (_, i) => ({
      key: `agent:main:otter-mail:other-${i}`,
      lastActivityAt: now,
    }));
    const read = { sessionKey: key, limit: 200 };
    const reads = () =>
      fixture.request.mock.calls.filter(
        ([method, params]) => method === "chat.history" && params.sessionKey === key,
      ).length;

    async function point(
      history: () => unknown,
      listed: object[] = others,
      kind: string | null = "message",
    ) {
      gateway((method, params) => {
        if (method === "sessions.list") return { sessions: listed.map((s) => ({ ...s })) };
        if (method === "agents.list")
          return { agents: [{ id: "main", identity: { name: "Rowan" } }] };
        if (method === "chat.history")
          return (params as { sessionKey: string }).sessionKey === key
            ? history()
            : { messages: [] };
        return undefined;
      });
      const started: AgentRun[] = [];
      openclaw.watch!(settings, [], (run) => started.push(run));
      await vi.waitFor(() =>
        expect(fixture.request).toHaveBeenCalledWith(
          "sessions.list",
          { limit: 200 },
          { signal: expect.any(AbortSignal) },
        ),
      );
      openclaw.delivered!(settings, key, kind ?? undefined);
      return started;
    }

    it("is read by its key past the list's first 200, now and once the delivery is written", async () => {
      let messages: unknown[] = [];
      const started = await point(() => ({ messages }));
      await vi.waitFor(() => expect(reads()).toBe(1));
      await time.adjust(10);
      expect(fixture.request).toHaveBeenCalledWith("chat.history", read, {
        signal: expect.any(AbortSignal),
      });
      expect(started).toEqual([]);

      messages = [delivered("d-far", "Your report is ready.", now)];
      await time.adjust(3000);
      await vi.waitFor(() =>
        expect(started).toEqual([
          {
            sessionId: key,
            requestId: "run:delivery:d-far",
            chat: { title: "Your report is ready." },
            deliveredAt: now,
            delivery: { kind: "message" },
          },
        ]),
      );
      expect(reads()).toBe(2);
    });

    it("starts its chat at once when what was delivered is there already", async () => {
      const started = await point(() => ({
        messages: [delivered("d-far", "Your report is ready.", now)],
      }));
      await vi.waitFor(() =>
        expect(started.map((run) => run.requestId)).toEqual(["run:delivery:d-far"]),
      );
      await time.adjust(3000);
      expect(started).toHaveLength(1);
    });

    it("starts its chat from its last run once the delivery has had time, however old or whoever sent it", async () => {
      const old = now - 3 * 24 * 60 * 60 * 1000;
      const started = await point(
        () => ({
          messages: [
            sent,
            row("req-1", [{ type: "text", text: "All checks passed." }], {
              recordTimestampMs: old,
            }),
          ],
        }),
        [...others, { key, lastActivityAt: old, displayName: "Watch the checks" }],
      );
      await vi.waitFor(() => expect(reads()).toBe(1));
      await time.adjust(10);
      expect(started).toEqual([]);

      await time.adjust(3000);
      await vi.waitFor(() =>
        expect(started).toEqual([
          { sessionId: key, requestId: "run:req-1", chat: { title: "Watch the checks" } },
        ]),
      );
    });

    it("loads the latest completed run on a Finished tap even when earlier or later deliveries exist", async () => {
      const started = await point(
        () => ({
          messages: [
            delivered("d-earlier", "Earlier automation summary.", now - 60_000),
            { ...sent, __openclaw: { idempotencyKey: "req-finished:user" } },
            row("req-finished", [{ type: "text", text: "Finished reply from desktop." }], {
              recordTimestampMs: now - 2000,
            }),
            delivered("d-later", "Later automation ping.", now - 1000),
          ],
        }),
        [...others, { key, lastActivityAt: now, displayName: "Desktop chat" }],
        "finished",
      );
      await vi.waitFor(() =>
        expect(started.map((r) => r.requestId)).toEqual([
          "run:delivery:d-later",
          "run:delivery:d-earlier",
          "run:req-finished",
        ]),
      );
    });

    it("loads the finished reply on a Finished tap while a later wake run is still going", async () => {
      const started = await point(
        () => ({
          messages: [
            { ...sent, __openclaw: { idempotencyKey: "req-finished:user" } },
            row("req-finished", [{ type: "text", text: "Finished reply." }], {
              recordTimestampMs: now - 60_000,
            }),
            row("wake-1", [
              { type: "toolCall", id: "c-1", name: "exec", arguments: { command: "date" } },
            ]),
          ],
        }),
        [
          ...others,
          {
            key,
            lastActivityAt: now - 60_000,
            displayName: "Desktop chat",
            activeRunIds: ["wake-1"],
          },
        ],
        "finished",
      );
      // The finished reply comes first: the chat follows one run at a time.
      await vi.waitFor(() =>
        expect(started.map((r) => r.requestId)).toEqual(["run:req-finished", "run:wake-1"]),
      );
    });

    it("loads the finished reply before a wake whose continuation is still going", async () => {
      const started = await point(
        () => ({
          messages: [
            { ...sent, __openclaw: { idempotencyKey: "req-finished:user" } },
            row("req-finished", [{ type: "text", text: "Finished reply." }], {
              recordTimestampMs: now - 60_000,
            }),
            row(
              "wake-1",
              [{ type: "toolCall", id: "y-2", name: "sessions_yield", arguments: {} }],
              {
                recordTimestampMs: now - 30_000,
              },
            ),
            { ...yieldResult, toolCallId: "y-2", __openclaw: { runId: "wake-1" } },
            row("announce:2", [{ type: "text", text: "Checking the subagent." }]),
          ],
        }),
        [
          ...others,
          {
            key,
            lastActivityAt: now - 30_000,
            displayName: "Desktop chat",
            activeRunIds: ["announce:2"],
          },
        ],
        "finished",
      );
      await vi.waitFor(() =>
        expect(started.map((r) => r.requestId)).toEqual(["run:req-finished", "run:wake-1"]),
      );
    });

    it("loads the finished reply, not the wake still going, for a session past the list's first page", async () => {
      const started = await point(
        () => ({
          messages: [
            { ...sent, __openclaw: { idempotencyKey: "req-finished:user" } },
            row("req-finished", [{ type: "text", text: "Finished reply." }], {
              recordTimestampMs: now - 60_000,
            }),
            row("wake-1", [{ type: "text", text: "Still working on it" }]),
          ],
          sessionInfo: { activeRunIds: ["wake-1"] },
        }),
        others,
        "finished",
      );
      await vi.waitFor(() =>
        expect(started.map((r) => r.requestId)).toEqual(["run:req-finished", "run:wake-1"]),
      );
    });

    it("does not run historical-run fallback for ordinary relay deliveries without a tap kind", async () => {
      const old = now - 3 * 24 * 60 * 60 * 1000;
      const started = await point(
        () => ({
          messages: [
            sent,
            row("req-old", [{ type: "text", text: "Old history." }], { recordTimestampMs: old }),
          ],
        }),
        [...others, { key, lastActivityAt: old, displayName: "Old chat" }],
        null,
      );
      await vi.waitFor(() => expect(reads()).toBe(1));
      await time.adjust(3010);
      expect(started).toEqual([]);
    });

    it("is let go once the delayed read can't find it, without holding up the others", async () => {
      const started = await point(() => {
        throw new Error("session not found");
      });
      await vi.waitFor(() => expect(reads()).toBe(1));
      await time.adjust(3000);
      await vi.waitFor(() => expect(reads()).toBe(2));
      await time.adjust(10);

      openclaw.delivered!(settings);
      await time.adjust(3010);
      expect(reads()).toBe(2);
      expect(started).toEqual([]);
      expect(fixture.request.mock.calls.filter(([m]) => m === "sessions.subscribe")).toHaveLength(
        1,
      );
    });
  });

  it("says it's a message the agent sent when the message tool delivered it", async () => {
    const now = Date.now();
    gateway((method) => {
      if (method === "sessions.list") return { sessions: [{ key: "s", lastActivityAt: now }] };
      if (method === "agents.list")
        return { agents: [{ id: "main", identity: { name: "Rowan" } }] };
      if (method === "chat.history")
        return { messages: [delivered("d-sent", "Your parcel arrived.", now, "delivery-mirror")] };
      return undefined;
    });
    const started: AgentRun[] = [];
    openclaw.watch!(settings, [{ id: "s", since: now - 1 }], (run) => started.push(run));
    await vi.waitFor(() =>
      expect(started).toEqual([
        {
          sessionId: "s",
          requestId: "run:delivery:d-sent",
          deliveredAt: now,
          delivery: { kind: "message" },
        },
      ]),
    );
  });

  describe("in an agent's main session", () => {
    const notice = (id: string, at: number) => ({
      ...delivered(id, "Automation paused.", at, "delivery-mirror"),
      openclawDeliveryMirror: {
        kind: "plugin-notice",
        pluginId: "cron",
        type: "system-notice",
        data: {},
      },
    });
    const watchRows = async (
      row: object,
      messages: (key: string) => object[],
      sessions: WatchedSession[] = [{ id: "agent:main:main", since: 0, cursor: "t:1" }],
    ) => {
      const keys = ["agent:main:main", "agent:pine:main"];
      gateway((method, params) => {
        if (method === "sessions.list")
          return {
            sessions: keys.map((key) => ({
              key,
              isMain: true,
              lastActivityAt: Date.now(),
              ...row,
            })),
          };
        if (method === "agents.list")
          return {
            agents: [
              { id: "main", identity: { name: "Rowan" } },
              { id: "pine", identity: { name: "Pine" } },
            ],
          };
        if (method === "cron.get") return { name: "Check the tracker" };
        if (method === "chat.history")
          return {
            sessionId: "t",
            messages: messages((params as { sessionKey: string }).sessionKey),
          };
        return undefined;
      });
      const started: AgentRun[] = [];
      const read = vi.fn();
      openclaw.watch!(settings, sessions, (run) => started.push(run), read);
      return { started, read };
    };

    it("marks the gateway's notices quiet, for each agent and each time, and nothing else", async () => {
      const now = Date.now();
      const { started } = await watchRows(
        {},
        (key) =>
          key === "agent:main:main"
            ? [
                notice("n-1", now - 3),
                notice("n-2", now - 2),
                delivered("d-1", "Two rows are overdue.", now - 1, "delivery-mirror"),
              ]
            : [notice("n-3", now)],
        [
          { id: "agent:main:main", since: 0 },
          { id: "agent:pine:main", since: 0 },
        ],
      );
      await vi.waitFor(() => expect(started).toHaveLength(4));
      const quiet = { kind: "message", quiet: true };
      expect(
        started.map((run) => [run.sessionId, run.requestId.split(":").at(-1), run.delivery]),
      ).toEqual([
        ["agent:main:main", "n-1", quiet],
        ["agent:main:main", "n-2", quiet],
        ["agent:main:main", "d-1", { kind: "message", from: "Rowan" }],
        ["agent:pine:main", "n-3", quiet],
      ]);
    });

    it("leaves a notice in an ordinary chat as it was", async () => {
      const now = Date.now();
      const { started } = await watchRows({ isMain: false }, () => [notice("n-1", now)]);
      await vi.waitFor(() => expect(started).toHaveLength(1));
      expect(started[0]!.delivery).toEqual({ kind: "message", from: "Rowan" });
    });

    it("is never named after what was sent to it", async () => {
      const derived = { derivedTitle: "Reminder: check the tracker", displayName: "Reminder" };
      const { read } = await watchRows(derived, () => []);
      await vi.waitFor(() =>
        expect(read).toHaveBeenCalledWith("agent:main:main", "t:1", "Main chat"),
      );
      expect((await Effect.runPromise(openclaw.listSessions(settings, 10)))[0]!.title).toBe(
        "Main chat",
      );
      openclaw.shutdown();
      openclaw = createOpenClaw(testAgent());
      const named = await watchRows({ ...derived, label: "Home" }, () => []);
      await vi.waitFor(() =>
        expect(named.read).toHaveBeenCalledWith("agent:main:main", "t:1", "Home"),
      );
    });

    it("isn't named after a scheduled task that delivers to it", async () => {
      const now = Date.now();
      const result = {
        ...delivered("d-1", "Two rows are overdue.", now),
        openclawAutomation: { jobId: "job-1" },
      };
      const { started } = await watchRows({}, () => [result], []);
      openclaw.delivered!(settings, "agent:main:main");
      await vi.waitFor(() =>
        expect(started).toMatchObject([
          {
            chat: { title: "Main chat" },
            delivery: { kind: "automation", name: "Check the tracker" },
          },
        ]),
      );
    });
  });

  it("isn't a delivery when the agent answered a message in this chat with the message tool", async () => {
    const now = Date.now();
    const reply = {
      ...delivered("d-reply", "Scheduled it.", now, "delivery-mirror"),
      __openclaw: {
        id: "d-reply",
        recordTimestampMs: now,
        idempotencyKey: "req-9:message-tool:abc",
      },
    };
    gateway((method) => {
      if (method === "sessions.list") return { sessions: [{ key: "s", lastActivityAt: now }] };
      if (method === "chat.history")
        return {
          messages: [
            { role: "user", content: "Schedule it", __openclaw: { idempotencyKey: "req-9:user" } },
            row("req-9", [{ type: "toolCall", id: "m-1", name: "message", arguments: {} }]),
            reply,
          ],
        };
      return undefined;
    });
    const started: AgentRun[] = [];
    openclaw.watch!(settings, [{ id: "s", since: now - 1 }], (run) => started.push(run));
    await vi.waitFor(() =>
      expect(started).toEqual([
        { sessionId: "s", requestId: "run:delivery:d-reply", deliveredAt: now },
      ]),
    );
  });

  it("describes an automation's schedule briefly", () => {
    expect(scheduleText({ kind: "cron", expr: "0 10,14,18 * * *", tz: "Europe/Berlin" })).toBe(
      "0 10,14,18 * * * (Europe/Berlin)",
    );
    expect(scheduleText({ kind: "every", everyMs: 30 * 60_000 })).toBe("Every 30m");
    expect(scheduleText({ kind: "every", everyMs: 6 * 3_600_000 })).toBe("Every 6h");
    expect(scheduleText({ kind: "at", at: "2026-11-08T10:00:00Z" })).toBe("Once");
  });

  it("is followed like a run: its text, then done", async () => {
    history = () => ({
      messages: [delivered("d-1", "Waiting on your approval.", 10)],
      sessionInfo: { activeRunIds: [] },
    });
    gateway();
    const events: ChatEvent[] = [];
    await Effect.runPromise(
      openclaw.resume!(
        { requestId: "run:delivery:d-1", sessionId: "agent:main:otter-mail:n-1" },
        settings,
        (e) => events.push(e),
      ),
    );
    expect(events).toEqual([
      {
        requestId: "run:delivery:d-1",
        type: "transcript",
        messages: [{ role: "assistant", text: "Waiting on your approval." }],
      },
      { requestId: "run:delivery:d-1", type: "done", responseId: null },
    ]);
  });

  it("leaves out the link to the cron run in the gateway's own UI", async () => {
    const link = "https://gw.example.ts.net:8447/chat/main/cron/job-1/run/run-1";
    history = () => ({
      messages: [delivered("d-1", `Hi Chris.\nInspect: ${link}`, 10)],
      sessionInfo: { activeRunIds: [] },
    });
    gateway();
    const events: ChatEvent[] = [];
    await Effect.runPromise(
      openclaw.resume!(
        { requestId: "run:delivery:d-1", sessionId: "agent:main:otter-mail:n-1" },
        settings,
        (e) => events.push(e),
      ),
    );
    expect(events[0]).toMatchObject({ messages: [{ role: "assistant", text: "Hi Chris." }] });
  });
});

describe("compaction in an OpenClaw turn", () => {
  const step = { kind: "tool", title: "Compacting context", compaction: true };
  const compaction = (payload: object) =>
    fixture.onEvent({ event: "agent", payload: { stream: "compaction", ...payload } });
  const codexRow = (itemId: string) => ({
    role: "custom",
    customType: "openclaw.context-compaction",
    content: "Context compacted",
    __openclaw: { itemId, id: `codex-context-compaction:${itemId}` },
  });

  async function sending() {
    history = () => ({ messages: [sent], sessionInfo: { activeRunIds: [] } });
    gateway();
    const turn = send();
    await vi.waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "chat.send",
        expect.anything(),
        expect.anything(),
      ),
    );
    return turn;
  }
  const steps = (events: ChatEvent[]) =>
    events.filter((e) => e.type === "tool" || e.type === "toolResult");

  it("shows the session's compactions, its own run's included, and no other session's", async () => {
    const { events, ended } = await sending();
    compaction({ runId: "req-1", sessionKey: "s", data: { phase: "start", itemId: "c-1" } });
    compaction({
      runId: "req-1",
      sessionKey: "s",
      data: { phase: "end", itemId: "c-1", completed: false, willRetry: true },
    });
    compaction({
      runId: "req-1",
      sessionKey: "s",
      data: { phase: "end", itemId: "c-1", completed: true },
    });
    compaction({ runId: "other", sessionKey: "t", data: { phase: "start" } });
    event("sessions.changed", { sessionId: "uuid-1" });
    compaction({ runId: "uuid-1:native-compact", data: { phase: "start" } });
    compaction({ runId: "uuid-1:native-compact", data: { phase: "end", completed: false } });
    compaction({ runId: "uuid-2:native-compact", data: { phase: "start" } });
    event("chat", { runId: "req-1", state: "final" });
    await ended;
    expect(steps(events)).toEqual([
      { requestId: "req-1", type: "tool", id: "compaction:c-1", step },
      { requestId: "req-1", type: "toolResult", id: "compaction:c-1", output: "" },
      { requestId: "req-1", type: "tool", id: "compaction:uuid-1:native-compact", step },
      {
        requestId: "req-1",
        type: "toolResult",
        id: "compaction:uuid-1:native-compact",
        output: "Context compaction failed",
      },
    ]);
  });

  it("shows what the Otter plugin reports of a compaction before the run", async () => {
    const { events, ended } = await sending();
    const plugin = (data: object) =>
      fixture.onEvent({
        event: "agent",
        payload: {
          runId: "uuid-1:compaction",
          sessionKey: "s",
          stream: "otter.compaction",
          data: { ...data, pluginId: "otter" },
        },
      });
    plugin({ phase: "start" });
    plugin({ phase: "end", completed: true });
    event("chat", { runId: "req-1", state: "final" });
    await ended;
    expect(steps(events)).toEqual([
      { requestId: "req-1", type: "tool", id: "compaction:uuid-1:compaction", step },
      { requestId: "req-1", type: "toolResult", id: "compaction:uuid-1:compaction", output: "" },
    ]);
  });

  it("shows one from the row it leaves, once, when it sent no events", async () => {
    const { events, ended } = await sending();
    event("session.message", { message: codexRow("c-2") });
    compaction({
      runId: "req-1",
      sessionKey: "s",
      data: { phase: "end", itemId: "c-2", completed: true },
    });
    event("chat", { runId: "req-1", state: "final" });
    await ended;
    expect(steps(events)).toEqual([
      { requestId: "req-1", type: "tool", id: "compaction:c-2", step },
      { requestId: "req-1", type: "toolResult", id: "compaction:c-2", output: "" },
      { requestId: "req-1", type: "toolResult", id: "compaction:c-2", output: "" },
    ]);
  });

  it("keeps one in the middle of the run in the turn read back from the session", async () => {
    history = () => ({
      messages: [
        sent,
        row("req-1", [{ type: "text", text: "Looking." }]),
        {
          role: "system",
          content: [{ type: "text", text: "Compaction" }],
          __openclaw: { kind: "compaction", id: "k-1" },
        },
        codexRow("c-3"),
        row("req-1", [{ type: "text", text: "Done." }]),
      ],
      sessionInfo: { activeRunIds: [] },
    });
    gateway();
    const events: ChatEvent[] = [];
    await Effect.runPromise(
      openclaw.resume!({ requestId: "req-1", sessionId: "s" }, settings, (e) => events.push(e)),
    );
    expect(events.find((e) => e.type === "transcript")).toMatchObject({
      messages: [
        { role: "assistant", text: "Looking." },
        { role: "assistant", text: "", toolCalls: [step] },
        { role: "assistant", text: "", toolCalls: [step] },
        { role: "assistant", text: "Done." },
      ],
    });
  });
});
