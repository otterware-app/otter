import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const fixture = vi.hoisted(() => ({
  dispatchGatewayMethod: vi.fn(),
  controlHooks: null,
}));

vi.mock("openclaw/plugin-sdk/channel-core", () => ({
  createChannelPluginBase: (base) => base,
  createChatChannelPlugin: (plugin) => plugin,
  defineChannelPluginEntry: (entry) => entry,
}));
vi.mock("openclaw/plugin-sdk/channel-inbound", () => ({
  toInboundMediaFacts: () => [],
}));
vi.mock("openclaw/plugin-sdk/channel-outbound", () => ({
  waitUntilAbort: () => Promise.resolve(),
}));
vi.mock("openclaw/plugin-sdk/concurrency-runtime", () => ({
  runInDetachedAsyncContext: (fn) => fn(),
}));
vi.mock("openclaw/plugin-sdk/channel-ingress-runtime", () => ({
  defineStableChannelIngressIdentity: (x) => x,
}));
vi.mock("openclaw/plugin-sdk/agent-runtime", () => ({
  resolveAgentConfig: () => undefined,
  resolveAgentIdentity: () => undefined,
  resolveAgentWorkspaceDir: () => "",
}));
vi.mock("openclaw/plugin-sdk/gateway-method-runtime", () => ({
  dispatchGatewayMethod: (...args) => fixture.dispatchGatewayMethod(...args),
}));
vi.mock("openclaw/plugin-sdk/routing", () => ({
  resolveAgentIdFromSessionKey: () => "main",
}));
vi.mock("openclaw/plugin-sdk/session-store-runtime", () => ({
  getSessionEntryAsync: async () => undefined,
}));
vi.mock("openclaw/plugin-sdk/webhook-request-guards", () => ({
  runDetachedWebhookWork: (fn) => fn(),
}));
vi.mock("./control.js", () => ({
  createBrowserControl: (hooks) => {
    fixture.controlHooks = hooks;
    return {
      take: vi.fn(),
      release: vi.fn(),
      input: vi.fn(),
      events: vi.fn(),
      upload: vi.fn(),
      allows: vi.fn(() => true),
      dispose: vi.fn(),
    };
  },
}));

const { default: plugin } = await import("./index.js");

beforeEach(() => {
  fixture.dispatchGatewayMethod.mockReset();
  fixture.controlHooks = null;
});

describe("the OpenClaw gateway plugin browser helper", () => {
  it("always targets the gateway host browser for /profiles, /dialogs, and /hooks/dialog", async () => {
    plugin.registerFull({
      logger: { warn: vi.fn() },
      config: {},
      runtime: { events: { onSessionTranscriptUpdate: vi.fn(() => vi.fn()) } },
      on: vi.fn(),
      registerTool: vi.fn(),
      registerGatewayMethod: vi.fn(),
      lifecycle: { onDispose: vi.fn() },
    });

    expect(fixture.controlHooks).toBeTruthy();

    fixture.dispatchGatewayMethod.mockImplementation(async (_method, params) => {
      if (params.path === "/profiles") {
        return {
          ok: true,
          payload: {
            profiles: [{ name: "openclaw", isDefault: true, cdpUrl: "http://127.0.0.1:18800/" }],
          },
        };
      }
      if (params.path === "/dialogs") {
        return {
          ok: true,
          payload: {
            browserState: {
              dialogs: {
                pending: [{ id: "dlg-1", type: "prompt", message: "Name?", defaultValue: "Ada" }],
              },
            },
          },
        };
      }
      if (params.path === "/hooks/dialog") {
        return { ok: true, payload: {} };
      }
      return { ok: false, error: { message: "unexpected" } };
    });

    await expect(fixture.controlHooks.cdpUrlFor("openclaw")).resolves.toBe(
      "http://127.0.0.1:18800/",
    );
    await expect(fixture.controlHooks.openDialog("tab-1", "openclaw")).resolves.toEqual({
      dialogType: "prompt",
      message: "Name?",
      defaultPrompt: "Ada",
    });
    await fixture.controlHooks.answerDialog("tab-1", "openclaw", {
      accept: true,
      promptText: "Grace",
    });

    expect(fixture.dispatchGatewayMethod.mock.calls).toEqual([
      [
        "browser.request",
        {
          method: "GET",
          path: "/profiles",
          target: "host",
        },
      ],
      [
        "browser.request",
        {
          method: "GET",
          path: "/dialogs",
          target: "host",
          query: { profile: "openclaw", targetId: "tab-1" },
        },
      ],
      [
        "browser.request",
        {
          method: "GET",
          path: "/dialogs",
          target: "host",
          query: { profile: "openclaw", targetId: "tab-1" },
        },
      ],
      [
        "browser.request",
        {
          method: "POST",
          path: "/hooks/dialog",
          target: "host",
          query: { profile: "openclaw" },
          body: { targetId: "tab-1", dialogId: "dlg-1", accept: true, promptText: "Grace" },
        },
      ],
    ]);
  });
});
