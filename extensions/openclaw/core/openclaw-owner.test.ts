import * as Effect from "effect/Effect";
import { GatewayProtocolRequestError } from "@openclaw/gateway-client/browser";
import { attempt } from "@otter/core/extension-kit";
import { setTestHost, type Platform } from "@otter/core/testing";
import type { ChatEvent, ToolCaller } from "@otter/core/extension-kit";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { OpenClawSettings } from "./settings.ts";
import { testAgent } from "./test-agent.ts";

const ALL_SCOPES = [
  "operator.read",
  "operator.write",
  "operator.approvals",
  "operator.questions",
  "operator.admin",
  "operator.pairing",
];

const fixture = vi.hoisted(() => ({
  request: vi.fn(),
  hello: {} as object,
  onEvent: (_event: { event: string; payload: unknown }) => {},
  invoke: vi.fn(),
}));
setTestHost({
  kind: "desktop",
  appVersion: "test",
  log: () => {},
  onResume: () => () => {},
} as unknown as Platform);
vi.mock("./installed-tools.ts", () => ({
  callGatewayTool: (...args: unknown[]) => attempt(() => fixture.invoke(...args)),
  gatewayTools: () => [],
}));
vi.mock("@openclaw/gateway-client/browser", async (original) => ({
  ...(await original<typeof import("@openclaw/gateway-client/browser")>()),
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
      this.options.onHello(fixture.hello);
    }
    stop() {}
    request = fixture.request;
  },
}));
const { createOpenClaw, agentRunsSince } = await import("./openclaw.ts");
const settings = { url: "wss://gateway.test" } as OpenClawSettings;
let openclaw = createOpenClaw(testAgent());
const owner = async () => (await Effect.runPromise(openclaw.settingsView!(settings))).owner;
function reset() {
  openclaw.shutdown();
  openclaw = createOpenClaw(testAgent());
  fixture.invoke.mockReset();
  fixture.request.mockReset();
  // What a turn still asks after it ends.
  fixture.request.mockImplementation(async () => ({}));
}
afterEach(reset);

function connect(methods: string[], scopes = ALL_SCOPES) {
  fixture.hello = { auth: { scopes }, features: { methods } };
}

function answer(extra: (method: string, params: unknown) => unknown = () => undefined) {
  fixture.request.mockImplementation(async (method: string, params: unknown) => {
    const result = extra(method, params);
    if (result instanceof Error) throw result;
    if (result !== undefined) return result;
    if (method === "chat.send" || method === "otter.chat.send") return { runId: "req-1" };
    if (method === "chat.history") return { messages: [], sessionInfo: {} };
    if (method === "question.list") return { questions: [] };
    return {};
  });
}

function send(runtimeMode: OpenClawSettings["runtimeMode"] = "approval-required") {
  const events: ChatEvent[] = [];
  void Effect.runPromise(
    openclaw.sendTurn(
      { requestId: "req-1", input: "Get my check-ins automation", sessionId: "s" },
      { ...settings, runtimeMode },
      (e) => events.push(e),
    ),
  );
  return events;
}

const sendsWith = (method: string) =>
  vi.waitFor(() =>
    expect(fixture.request).toHaveBeenCalledWith(
      method,
      {
        sessionKey: "s",
        message: "Get my check-ins automation",
        idempotencyKey: "req-1",
        // Otter's channel hears which device it's from: that device runs the run's tool calls.
        ...(method === "otter.chat.send" && { device: expect.any(String) }),
      },
      expect.anything(),
    ),
  );
const methods = () => fixture.request.mock.calls.map(([method]) => method);

describe("device calls at the end of a run", () => {
  function pendingTool() {
    let offer!: (value: unknown) => void;
    let accept!: () => void;
    const next = new Promise((resolve) => {
      offer = resolve;
    });
    const taken = new Promise((resolve) => {
      accept = () => resolve({ ok: true });
    });
    fixture.invoke.mockImplementation(
      async (caller: ToolCaller, _name: string, _args: object, signal: AbortSignal) => {
        expect(caller.turn()?.requestId).toBe("req-1");
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        return { text: "Stopped", isError: true };
      },
    );
    let polled = false;
    connect(["chat.send", "otter.tools.next"]);
    answer((method, params) => {
      if (method === "otter.tools.next") {
        if (polled) return new Promise(() => {});
        polled = true;
        return next;
      }
      if (method === "otter.tools.result")
        return (params as { taken?: boolean }).taken ? taken : { ok: true };
    });
    const events = send();
    return {
      async offer() {
        await sendsWith("chat.send");
        offer({
          calls: [
            { callId: "call-1", sessionKey: "s", runId: "req-1", name: "ext_run_tool", args: {} },
          ],
        });
        await vi.waitFor(() => expect(methods()).toContain("otter.tools.result"));
      },
      accept,
      async finish() {
        fixture.onEvent({
          event: "chat",
          payload: { sessionKey: "s", runId: "req-1", state: "final" },
        });
        await vi.waitFor(() => expect(events.some((event) => event.type === "done")).toBe(true));
      },
    };
  }

  it("releases an unanswered local approval when the gateway gives up before the user answers", async () => {
    const call = pendingTool();
    call.accept();
    await call.offer();
    expect(fixture.invoke).toHaveBeenCalledOnce();
    await call.finish();
    await vi.waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "otter.tools.result",
        expect.objectContaining({ callId: "call-1", isError: true, text: "Stopped" }),
        { signal: expect.any(AbortSignal) },
      ),
    );
  });

  it("does not start a tool picked up after its turn ended", async () => {
    const call = pendingTool();
    await call.offer();
    await call.finish();
    call.accept();
    await vi.waitFor(() =>
      expect(fixture.request).toHaveBeenCalledWith(
        "otter.tools.result",
        expect.objectContaining({ callId: "call-1", isError: true, text: "The turn ended." }),
        { signal: expect.any(AbortSignal) },
      ),
    );
    expect(fixture.invoke).not.toHaveBeenCalled();
  });
});

describe("the access a chat's session has on the gateway", () => {
  const patches = () =>
    fixture.request.mock.calls.filter(([method]) => method === "sessions.patch").map(([, p]) => p);
  const inMode = (permissionMode?: string) =>
    answer((method) =>
      method === "sessions.describe" ? { session: { key: "s", permissionMode } } : undefined,
    );

  it("is full before the message goes, when the agent has full access", async () => {
    connect(["chat.send"]);
    answer();
    send("full-access");
    await sendsWith("chat.send");
    expect(patches()).toEqual([{ key: "s", permissionMode: "full" }]);
    expect(methods().indexOf("sessions.patch")).toBeLessThan(methods().indexOf("chat.send"));
  });

  it("is taken back when the agent is supervised, leaving other modes alone", async () => {
    connect(["chat.send"]);
    inMode("full");
    send();
    await sendsWith("chat.send");
    expect(patches()).toEqual([{ key: "s", permissionMode: null }]);

    reset();
    connect(["chat.send"]);
    inMode("guarded");
    send();
    await sendsWith("chat.send");
    expect(patches()).toEqual([]);
  });

  it("doesn't send a supervised message while full access can't be taken back", async () => {
    connect(["chat.send"]);
    answer((method) => {
      if (method === "sessions.describe") return { session: { permissionMode: "full" } };
      if (method === "sessions.patch") return new GatewayProtocolRequestError({ message: "no" });
    });
    const events = send();
    await vi.waitFor(() => expect(events.some((e) => e.type === "error")).toBe(true));
    expect(methods()).not.toContain("chat.send");
  });

  it("sends anyway when the gateway refuses full access, or the device can't give it", async () => {
    connect(["chat.send"]);
    answer((method) =>
      method === "sessions.patch" ? new GatewayProtocolRequestError({ message: "no" }) : undefined,
    );
    send("full-access");
    await sendsWith("chat.send");

    reset();
    connect(["chat.send"], ["operator.read", "operator.write"]);
    answer();
    send("full-access");
    await sendsWith("chat.send");
    expect(patches()).toEqual([]);
  });
});

describe("what you send from Otter", () => {
  it("goes through the Otter channel, as its owner, when the gateway has the plugin", async () => {
    connect(["chat.send", "otter.chat.send"]);
    answer();
    send();
    await sendsWith("otter.chat.send");
    expect(methods()).not.toContain("chat.send");
  });

  it("is chat.send when the gateway doesn't list Otter as an owner, or has no plugin", async () => {
    connect(["chat.send", "otter.chat.send"]);
    answer((method) => (method === "otter.chat.send" ? new Error("otter_not_owner") : undefined));
    send();
    await sendsWith("chat.send");

    reset();
    connect(["chat.send"]);
    answer();
    send();
    await sendsWith("chat.send");
    expect(methods()).not.toContain("otter.chat.send");
  });

  it("is chat.send from a device without full access, which the plugin's method needs", async () => {
    connect(["chat.send", "otter.chat.send"], ["operator.read", "operator.write"]);
    answer();
    send();
    await sendsWith("chat.send");
    expect(methods()).not.toContain("otter.chat.send");
  });

  it("isn't sent twice when the plugin fails for another reason", async () => {
    connect(["chat.send", "otter.chat.send"]);
    answer((method) =>
      method === "otter.chat.send"
        ? new GatewayProtocolRequestError({ message: "unreachable" })
        : undefined,
    );
    const events = send();
    await vi.waitFor(() => expect(events.some((e) => e.type === "error")).toBe(true));
    expect(methods()).not.toContain("chat.send");
  });

  it("checks history before retrying an owner send that lost confirmation", async () => {
    connect(["chat.send", "otter.chat.send"]);
    answer((method) => {
      if (method === "otter.chat.send") return new Error("unreachable");
      if (method === "chat.history")
        return { messages: [{ role: "user", __openclaw: { idempotencyKey: "req-1:user" } }] };
    });
    send();
    await vi.waitFor(() => expect(methods()).toContain("sessions.messages.subscribe"), {
      timeout: 3000,
    });
    expect(methods().filter((method) => method === "otter.chat.send")).toHaveLength(1);
    expect(methods()).not.toContain("chat.send");
  });

  it("steers the same way, so the gateway doesn't turn a steer into a turn of its own without the owner", async () => {
    connect(["chat.send", "otter.chat.send"]);
    answer();
    send();
    await sendsWith("otter.chat.send");
    expect(await Effect.runPromise(openclaw.steer!("req-1", "Make sure to fix everything"))).toBe(
      true,
    );
    expect(fixture.request).toHaveBeenCalledWith(
      "otter.chat.send",
      expect.objectContaining({ sessionKey: "s", message: "Make sure to fix everything" }),
      expect.anything(),
    );
    expect(methods()).not.toContain("chat.send");
  });

  it("is still this device's send when it comes back under the channel's own key", () => {
    const viaChannel = {
      role: "user",
      content: "Get my check-ins automation",
      idempotencyKey: "channel-user:v1:abc",
      __openclaw: {
        idempotencyKey: "channel-user:v1:abc",
        transport: { channel: "otter", messageId: "req-1" },
        runId: "req-1",
      },
    };
    const reply = {
      role: "assistant",
      content: [{ type: "text", text: "Gentle life-context check-ins." }],
      __openclaw: { runId: "req-1" },
    };
    expect(agentRunsSince([viaChannel, reply], 0)).toEqual([]);
  });
});

describe("listing Otter as the gateway's owner", () => {
  it("adds it beside the owners there are, lets its plugin brief the agent, and says when both are so", async () => {
    connect(["otter.chat.send"]);
    let owners: string[] = ["telegram:111"];
    let briefed: boolean | undefined;
    answer((method, params) => {
      if (method === "config.get")
        return {
          sourceConfig: {
            commands: { ownerAllowFrom: owners },
            plugins: { entries: { otter: { hooks: { allowConversationAccess: briefed } } } },
          },
          hash: "h-1",
        };
      if (method === "config.patch") {
        const patch = JSON.parse((params as { raw: string }).raw);
        owners = patch.commands.ownerAllowFrom;
        briefed = patch.plugins.entries.otter.hooks.allowConversationAccess;
        return { ok: true };
      }
      return undefined;
    });
    await Effect.runPromise(openclaw.checkStatus(settings));
    expect(await owner()).toBe(false);

    await Effect.runPromise(openclaw.allowOwner(settings));
    expect(fixture.request).toHaveBeenCalledWith(
      "config.patch",
      expect.objectContaining({ baseHash: "h-1", replacePaths: ["commands.ownerAllowFrom"] }),
      { signal: expect.any(AbortSignal) },
    );
    expect(owners).toEqual(["telegram:111", "otter:owner"]);
    expect(briefed).toBe(true);
    expect(await owner()).toBe(true);
  });

  it("asks again when Otter is an owner but its plugin may not brief the agent yet", async () => {
    connect(["otter.chat.send"]);
    let owners: string[] = ["otter:owner"];
    let briefed: boolean | undefined;
    answer((method, params) => {
      if (method === "config.get")
        return {
          sourceConfig: {
            commands: { ownerAllowFrom: owners },
            plugins: { entries: { otter: { hooks: { allowConversationAccess: briefed } } } },
          },
          hash: "h-2",
        };
      if (method === "config.patch") {
        const patch = JSON.parse((params as { raw: string }).raw);
        owners = patch.commands.ownerAllowFrom;
        briefed = patch.plugins.entries.otter.hooks.allowConversationAccess;
        return { ok: true };
      }
      return undefined;
    });
    await Effect.runPromise(openclaw.checkStatus(settings));
    expect(await owner()).toBe(false);
    await Effect.runPromise(openclaw.allowOwner(settings));
    expect(owners).toEqual(["otter:owner"]);
    expect(briefed).toBe(true);
  });

  it("isn't asked about without the plugin", async () => {
    connect(["chat.send"]);
    answer();
    await Effect.runPromise(openclaw.checkStatus(settings));
    expect(await owner()).toBe(null);
    expect(fixture.request).not.toHaveBeenCalledWith("config.get", expect.anything(), {
      signal: expect.any(AbortSignal),
    });
  });
});
