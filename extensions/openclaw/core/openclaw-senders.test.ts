import * as Effect from "effect/Effect";
import { setTestHost, type Platform } from "@otter/core/testing";
import type { AgentRun, ChatEvent } from "@otter/core/extension-kit";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { agentRunsSince, newRuns } from "./deliveries.ts";
import { runChains, turnRows } from "./run-state.ts";
import { isYours, senderOf } from "./rows.ts";
import type { OpenClawSettings } from "./settings.ts";
import { testAgent } from "./test-agent.ts";
import { sessionTitle } from "./titles.ts";
import { transcript } from "./transcript.ts";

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
const { createOpenClaw } = await import("./openclaw.ts");
const settings = { url: "wss://gateway.test" } as OpenClawSettings;
let openclaw = createOpenClaw(testAgent());
afterEach(() => {
  openclaw.shutdown();
  openclaw = createOpenClaw(testAgent());
  fixture.request.mockReset();
});

// Rows as OpenClaw 2026.12.21 writes them, with made-up sessions.
const SOURCE = "agent:main:otter-mail:source";
const HERE = "agent:pine:otter-mail:here";
const sentBy = (runId: string, text: string, extra: object = {}) => ({
  role: "assistant",
  content: text,
  idempotencyKey: `${runId}:user`,
  provenance: { kind: "inter_session", sourceSessionKey: SOURCE, sourceTool: "sessions_send" },
  senderLabel: "Forwarded from main",
  senderSession: { sessionKey: SOURCE, agentId: "main" },
  __openclaw: {
    id: `row-${runId}`,
    idempotencyKey: `${runId}:user`,
    recordTimestampMs: 1,
    runId,
    ...extra,
  },
});
const mine = (id: string, content: string) => ({
  role: "user",
  content,
  provenance: { kind: "external_user" },
  __openclaw: { idempotencyKey: `${id}:user`, runId: id },
});
const reply = (runId: string, text: string, at = 1) => ({
  role: "assistant",
  content: [{ type: "text", text }],
  __openclaw: { runId, recordTimestampMs: at },
});
const delivered = (origin: object | undefined, model = "automation-result") => ({
  role: "assistant",
  api: "openclaw-transcript",
  provider: "openclaw",
  model,
  content: [{ type: "text", text: "Harbor is live." }],
  ...(origin && { openclawAutomation: origin }),
  __openclaw: {
    id: "d",
    idempotencyKey: "outbound-delivery:run-1:message-tool:abc:0",
    recordTimestampMs: Date.now(),
  },
});

function gateway(history: () => object, key = HERE) {
  fixture.request.mockImplementation(async (method: string, params: { id?: string }) => {
    if (method === "sessions.list") return { sessions: [{ key, lastActivityAt: Date.now() }] };
    if (method === "chat.history") return { sessionId: "t", sessionInfo: {}, ...history() };
    if (method === "agents.list")
      return {
        agents: [
          { id: "main", identity: { name: "Juniper" } },
          { id: "pine", identity: { name: "Pine" } },
        ],
      };
    if (method === "cron.get" && params.id === "brief") return { name: "Morning brief" };
    if (method === "cron.get") throw new Error("not found");
    if (method === "question.list") return { questions: [] };
    return {};
  });
}

async function deliveryOf(row: object, key = HERE) {
  const started: AgentRun[] = [];
  gateway(() => ({ messages: [row] }), key);
  openclaw.watch!(settings, [{ id: key, since: 0 }], (run) => started.push(run));
  await vi.waitFor(() => expect(started).toHaveLength(1));
  return started[0]!.delivery;
}

describe("what a delivery came from", () => {
  it("is another agent's message, though the gateway keeps it as an automation's result", async () => {
    expect(await deliveryOf(delivered({ kind: "session", sessionKey: SOURCE }))).toEqual({
      kind: "message",
      from: "Juniper",
      sessionId: SOURCE,
    });
  });

  it("is the same agent's, sent from another of its chats", async () => {
    const source = "agent:pine:otter-mail:other";
    expect(await deliveryOf(delivered({ kind: "session", sessionKey: source }))).toEqual({
      kind: "message",
      from: "Pine",
      sessionId: source,
    });
  });

  it("is a scheduled task's when the scheduler wrote it", async () => {
    const origin = { kind: "cron", jobId: "brief", runId: "cron:brief:1" };
    expect(await deliveryOf(delivered(origin))).toEqual({
      kind: "automation",
      jobId: "brief",
      name: "Morning brief",
    });
  });

  it("is a scheduled task's when a run of the task sent it itself", async () => {
    const origin = { kind: "session", sessionKey: "agent:main:cron:brief:run:1" };
    expect(await deliveryOf(delivered(origin))).toMatchObject({
      kind: "automation",
      jobId: "brief",
    });
  });

  it.each([
    ["nothing", undefined],
    ["an unreadable origin", { kind: "session", sessionKey: 7 }],
    ["an origin it doesn't know", { kind: "workflow" }],
  ])("claims neither a schedule nor a sender from %s", async (_name, origin) => {
    expect(await deliveryOf(delivered(origin))).toEqual({ kind: "message" });
  });

  it("names no agent the gateway doesn't list", async () => {
    const sessionKey = "agent:gone:main";
    expect(await deliveryOf(delivered({ kind: "session", sessionKey }))).toEqual({
      kind: "message",
      sessionId: sessionKey,
    });
  });
});

it("never names a session by its key", () => {
  const key = "agent:main:otter-mail:1111";
  expect(sessionTitle({ key, displayName: "otter-mail:1111" })).toBeUndefined();
  expect(sessionTitle({ key, displayName: "otter-mail:1111", label: "Harbor" })).toBe("Harbor");
});

describe("what another session sends the agent", () => {
  const request = sentBy("run-2", "Pick a codename.");
  const rows = [mine("req-1", "Hello"), reply("req-1", "Hi."), request, reply("run-2", "Kestrel")];

  it("is neither yours nor the agent's own words", () => {
    expect(isYours(request)).toBe(false);
    expect(transcript(rows)).toEqual([
      { role: "user", text: "Hello" },
      { role: "assistant", text: "Hi." },
      {
        role: "system",
        id: "row-run-2",
        text: "Pick a codename.",
        sender: { sessionId: SOURCE },
        run: "run-2",
      },
      { role: "assistant", text: "Kestrel" },
    ]);
  });

  it("starts a run of its own, which it stays with", () => {
    expect(turnRows(rows, "req-1", "req-1")).toEqual([rows[1]]);
    expect(turnRows(rows, "run:run-2", "run-2")).toEqual([rows[2], rows[3]]);
    expect(agentRunsSince(rows, 0)).toEqual(["run-2"]);
  });

  it("is in its run before the gateway writes that there", () => {
    const early = { ...request, __openclaw: { id: "row", idempotencyKey: "run-2:user" } };
    expect(turnRows([rows[0], rows[1], early, rows[3]], "run:run-2", "run-2")).toEqual([
      early,
      rows[3],
    ]);
  });

  it("joins the run it steered, in its place", () => {
    const steer = sentBy("send-3", "Mention harbor.", {
      runId: undefined,
      steerTargetRunId: "req-1",
    });
    const steered = [rows[0], reply("req-1", "Starting."), steer, reply("req-1", "Harbor.")];
    expect(runChains(steered)).toHaveLength(1);
    expect(transcript(turnRows(steered, "req-1", "req-1")!)).toEqual([
      { role: "assistant", text: "Starting." },
      {
        role: "system",
        id: "row-send-3",
        text: "Mention harbor.",
        sender: { sessionId: SOURCE },
        steered: true,
      },
      { role: "assistant", text: "Harbor." },
    ]);
    expect(agentRunsSince(steered, 0)).toEqual([]);
  });

  it("isn't a turn when nothing came of it", () => {
    expect(agentRunsSince([rows[0], rows[1], request], 0)).toEqual([]);
  });

  it("shows a child's opening task as its parent's, not yours", () => {
    const task = {
      ...mine("run-4", "Check the links."),
      provenance: { kind: "inter_session", sourceSessionKey: SOURCE, sourceTool: "sessions_spawn" },
    };
    expect(transcript([task])).toMatchObject([
      { role: "system", text: "Check the links.", sender: { sessionId: SOURCE } },
    ]);
  });

  it("catches up on what a child session answered its parent", () => {
    const provenance = {
      kind: "inter_session",
      sourceSessionKey: SOURCE,
      sourceTool: "sessions_spawn",
    };
    const task = { ...sentBy("run-4", "Check the links."), role: "user", provenance };
    expect(agentRunsSince([task, reply("run-4", "Moored.")], 0)).toEqual(["run-4"]);
    expect(runChains([task, reply("run-4", "Moored."), reply("run-5", "Later.")])).toHaveLength(2);
  });

  it("isn't taken for read when only the message was there, before its run started", () => {
    const lastRun = new Map<string, Record<string, unknown> | undefined>();
    expect(newRuns(lastRun, HERE, rows.slice(0, 3), [request])).toEqual([]);
    expect(newRuns(lastRun, HERE, rows, [rows[3]])).toEqual(["run-2"]);
  });

  it("keeps all of a message that says the time as the scheduler does", () => {
    const text = "Meeting details\nCurrent time: 09:00\nPlease confirm.";
    expect(transcript([sentBy("run-7", text)])).toMatchObject([{ text }]);
  });

  it("keeps all of what a scheduled run forwards, too", () => {
    const text = "Tide table\nCurrent time: 09:00\nPlease check.";
    const provenance = {
      kind: "inter_session",
      sourceSessionKey: "agent:main:cron:brief:run:1",
      sourceTool: "sessions_send",
    };
    expect(transcript([{ ...sentBy("run-8", text), provenance }])).toMatchObject([
      { text, sender: { scheduled: true } },
    ]);
  });

  it("leaves a run still going out of an opened session, to be followed live", async () => {
    gateway(() => ({
      messages: [mine("req-1", "Hello"), reply("req-1", "Hi."), request],
      sessionInfo: { activeRunIds: ["run-2"] },
    }));
    expect(await Effect.runPromise(openclaw.readSession(settings, HERE))).toEqual([
      { role: "user", text: "Hello" },
      { role: "assistant", text: "Hi." },
    ]);
    gateway(() => ({
      messages: [mine("req-1", "Hello")],
      sessionInfo: { activeRunIds: ["req-1"] },
    }));
    expect(await Effect.runPromise(openclaw.readSession(settings, HERE))).toHaveLength(1);
  });

  it("shows nothing of an envelope the gateway left on, only that something came", () => {
    const raw = {
      ...request,
      role: "user",
      content: `[Inter-session message] sourceSession=${SOURCE} isUser=false\nThis content was routed…\nPick a codename.`,
    };
    expect(transcript([raw])).toMatchObject([{ role: "system", text: "" }]);
  });

  it("leaves out the gateway's own traffic between sessions", () => {
    const provenance = {
      kind: "inter_session",
      sourceSessionKey: SOURCE,
      sourceTool: "subagent_announce",
    };
    expect(transcript([{ ...mine("run-5", "Result: …"), provenance }])).toEqual([]);
  });

  it("keeps yours what you typed to look like one", () => {
    const text = `[Inter-session message] sourceSession=${SOURCE} sourceTool=sessions_send isUser=false\nHi`;
    const typed = mine("req-6", text);
    expect(senderOf(typed)).toBeUndefined();
    expect(transcript([typed])).toEqual([{ role: "user", text }]);
  });

  it("says a scheduled task sent its own prompt, without the scheduler's preamble", () => {
    const prompt = {
      ...request,
      content: "Summarise my inbox\nCurrent time: Monday\nThis is an unattended run.",
      provenance: {
        kind: "internal_system",
        sourceTool: "cron",
        jobId: "brief",
        runId: "1",
        sourceSessionKey: "agent:main:cron:brief",
      },
      senderSession: { label: "Morning brief" },
    };
    expect(transcript([prompt])).toMatchObject([
      { text: "Summarise my inbox", sender: { scheduled: true, name: "Morning brief" } },
    ]);
  });

  it("is followed live, then read back the same after a reconnect, without a second turn", async () => {
    let messages: object[] = [rows[0], rows[1]];
    let activeRunIds: string[] = [];
    gateway(() => ({ messages, sessionInfo: { activeRunIds } }));
    const started: AgentRun[] = [];
    openclaw.watch!(settings, [{ id: HERE, since: 0, cursor: "t:1" }], (run) => started.push(run));
    await vi.waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "chat.history",
        expect.anything(),
        expect.anything(),
      ),
    );
    const emit = (event: string, payload: object) =>
      fixture.onEvent({ event, payload: { sessionKey: HERE, ...payload } });
    emit("session.message", { message: request });
    emit("agent", { runId: "run-2", stream: "lifecycle", data: { phase: "start" } });
    expect(started).toEqual([{ sessionId: HERE, requestId: "run:run-2" }]);

    messages = [rows[0], rows[1], request];
    activeRunIds = ["run-2"];
    const events: ChatEvent[] = [];
    const ended = Effect.runPromise(
      openclaw.resume!({ requestId: "run:run-2", sessionId: HERE }, settings, (e) =>
        events.push(e),
      ),
    );
    await vi.waitFor(() => expect(events.some((e) => e.type === "transcript")).toBe(true));
    emit("session.message", { message: request });
    messages = rows;
    activeRunIds = [];
    emit("chat", { runId: "run-2", state: "final", message: rows[3] });
    await ended;
    const sent = {
      role: "system",
      id: "row-run-2",
      text: "Pick a codename.",
      sender: { sessionId: SOURCE },
    };
    expect(events.findLast((e) => e.type === "transcript")).toMatchObject({
      messages: [sent, { role: "assistant", text: "Kestrel" }],
    });
    expect(events.filter((e) => e.type === "received")).toEqual([
      {
        requestId: "run:run-2",
        type: "received",
        id: "row-run-2",
        text: "Pick a codename.",
        sender: { sessionId: SOURCE },
      },
    ]);
    expect(started).toHaveLength(1);
  });
});

describe("an answer the agent gave with its message tool", () => {
  const call = (id: string, args: object) => ({
    role: "assistant",
    content: [{ type: "toolCall", id, name: "message", arguments: { action: "send", ...args } }],
    __openclaw: { runId: "announce:1", recordTimestampMs: 2 },
  });
  const result = (id: string, to: string, deliveryStatus = "sent") => ({
    role: "toolResult",
    toolCallId: id,
    toolName: "message",
    content: [{ type: "text", text: JSON.stringify({ channel: "otter", to, deliveryStatus }) }],
    __openclaw: { runId: "announce:1" },
  });
  const here = `chat:${HERE}`;
  const said = (rows: object[]) =>
    transcript(rows as Record<string, unknown>[], HERE)
      .filter((m) => m.role === "assistant" && m.text)
      .map((m) => m.text);

  it("is said in this chat, whether it names it or not", () => {
    expect(said([call("m", { message: "All moored.", final: true }), result("m", here)])).toEqual([
      "All moored.",
    ]);
    expect(said([call("m", { message: "All moored.", target: here }), result("m", here)])).toEqual([
      "All moored.",
    ]);
  });

  it.each([
    ["went to another chat", result("m", "chat:agent:pine:otter-mail:other")],
    ["went to a new one", result("m", "chat:new")],
    ["failed", result("m", here, "failed")],
    ["is still going", undefined],
  ])("isn't when it %s", (_name, end) => {
    expect(said([call("m", { message: "Hello" }), ...(end ? [end] : [])])).toEqual([]);
  });

  it("shows once live, after the step that sent it", async () => {
    gateway(() => ({
      messages: [mine("req-1", "Hello")],
      sessionInfo: { activeRunIds: ["req-1"] },
    }));
    const events: ChatEvent[] = [];
    const ended = Effect.runPromise(
      openclaw.resume!({ requestId: "req-1", sessionId: HERE }, settings, (e) => events.push(e)),
    );
    await vi.waitFor(() => expect(events.some((e) => e.type === "transcript")).toBe(true));
    const tool = (data: object) =>
      fixture.onEvent({
        event: "agent",
        payload: { sessionKey: HERE, runId: "req-1", stream: "tool", data },
      });
    const args = { action: "send", message: "All moored.", final: true };
    const end = {
      phase: "result",
      toolCallId: "m",
      result: { content: result("m", here).content },
    };
    tool({ phase: "start", toolCallId: "m", name: "message", args });
    tool(end);
    tool(end);
    const live = events.filter((e) => e.type !== "transcript");
    openclaw.shutdown();
    await ended;
    expect(live.map((e) => e.type)).toEqual(["tool", "toolResult", "text"]);
    expect(live.at(-1)).toMatchObject({ type: "text", id: "said:m", text: "All moored." });
  });

  it.each([
    ["ends", { state: "final", message: {} }],
    ["is called failed for writing no reply", { state: "error", errorMessage: "No result." }],
  ])("is read back when the gateway only named the tool, and the run %s", async (_name, end) => {
    let messages: object[] = [mine("req-1", "Hello")];
    fixture.request.mockImplementation(async (method: string) => {
      if (method === "chat.send") return { runId: "req-1" };
      if (method === "chat.history") return { sessionId: "t", messages, sessionInfo: {} };
      return method === "question.list" ? { questions: [] } : {};
    });
    const events: ChatEvent[] = [];
    const ended = Effect.runPromise(
      openclaw.sendTurn({ requestId: "req-1", input: "Hello", sessionId: HERE }, settings, (e) =>
        events.push(e),
      ),
    );
    await vi.waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "question.list",
        expect.anything(),
        expect.anything(),
      ),
    );
    const emit = (event: string, payload: object) =>
      fixture.onEvent({ event, payload: { sessionKey: HERE, runId: "req-1", ...payload } });
    const item = { kind: "tool", name: "message", toolCallId: "m", itemId: "m" };
    emit("agent", { stream: "item", data: { ...item, phase: "start" } });
    const inRun = { __openclaw: { runId: "req-1" } };
    messages = [
      ...messages,
      { ...call("m", { message: "All moored.", final: true }), ...inRun },
      { ...result("m", here), ...inRun },
    ];
    emit("agent", { stream: "item", data: { ...item, phase: "end", status: "failed" } });
    emit("chat", end);
    await ended;
    expect(events.at(-1)?.type).toBe("done");
    const read = events.findLast((e) => e.type === "transcript");
    expect(read?.messages.at(-1)).toEqual({ role: "assistant", text: "All moored." });
  });

  it("says why when a restarted gateway gave the run up", async () => {
    const note = {
      role: "custom",
      customType: "run-failed-before-reply",
      display: true,
      content: "OpenClaw did not resume this run after the Gateway restarted.",
      __openclaw: { runId: "restart-resume:req-1" },
    };
    gateway(() => ({ messages: [mine("req-1", "Hello"), note] }));
    const events: ChatEvent[] = [];
    await Effect.runPromise(
      openclaw.resume!({ requestId: "req-1", sessionId: HERE }, settings, (e) => events.push(e)),
    );
    expect(events.at(-1)).toEqual({
      requestId: "req-1",
      type: "error",
      message: `agent_error: ${note.content}`,
    });
  });

  it.each(["announce:1:message-tool:m", "outbound-delivery:announce:1:message-tool:m:0"])(
    "isn't repeated by the copy some gateways keep of it (%s)",
    async (idempotencyKey) => {
      const copy = {
        ...delivered(undefined, "delivery-mirror"),
        content: [{ type: "text", text: "All moored." }],
        __openclaw: { id: "copy", idempotencyKey, recordTimestampMs: Date.now() },
      };
      const rows = [
        mine("req-1", "Hello"),
        call("m", { message: "All moored." }),
        result("m", here),
        copy,
      ];
      expect(said(rows)).toEqual(["All moored."]);
      expect(said([rows[0], rows[1], copy, rows[2]])).toEqual(["All moored."]);
      const started: AgentRun[] = [];
      gateway(() => ({ messages: rows }));
      openclaw.watch!(settings, [{ id: HERE, since: 0 }], (run) => started.push(run));
      await vi.waitFor(() => expect(started).not.toHaveLength(0));
      expect(started.map((run) => run.requestId)).toEqual(["run:announce:1"]);
    },
  );

  it("shows when the run, picked up again after the tool ran, is then called failed", async () => {
    let messages: object[] = [mine("req-1", "Hello")];
    gateway(() => ({ messages, sessionInfo: { activeRunIds: ["req-1"] } }));
    const events: ChatEvent[] = [];
    const ended = Effect.runPromise(
      openclaw.resume!({ requestId: "req-1", sessionId: HERE }, settings, (e) => events.push(e)),
    );
    await vi.waitFor(() => expect(events.some((e) => e.type === "transcript")).toBe(true));
    const inRun = { __openclaw: { runId: "req-1" } };
    messages = [
      ...messages,
      { ...call("m", { message: "All moored.", final: true }), ...inRun },
      { ...result("m", here), ...inRun },
    ];
    fixture.onEvent({
      event: "chat",
      payload: { sessionKey: HERE, runId: "req-1", state: "error", errorMessage: "No result." },
    });
    await ended;
    expect(events.at(-1)?.type).toBe("done");
    expect(events.findLast((e) => e.type === "transcript")?.messages.at(-1)?.text).toBe(
      "All moored.",
    );
  });
});
