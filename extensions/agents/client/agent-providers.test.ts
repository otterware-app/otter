import { describe, expect, it } from "vite-plus/test";
import {
  canRunChat,
  canStartChat,
  enabledModels,
  resolveChatProvider,
  startingModel,
} from "./agent-providers.ts";
import type { ProviderSnapshot, ProvidersState } from "./api.ts";
import { agentNameOf } from "./chat-list.ts";

const gateway = (disabledAgents: string[]) =>
  ({
    id: "gw",
    kind: "openclaw",
    name: "Studio",
    enabled: true,
    installed: true,
    status: "ready",
    checkedAt: 1,
    models: [
      { slug: "main", name: "Main", isDefault: true },
      { slug: "research", name: "Research" },
    ],
    model: "research",
    settings: { enabled: true, model: "research", disabledAgents },
  }) as unknown as ProviderSnapshot;

describe("a gateway's agents turned off", () => {
  it("stay named, but run no chat and start none", () => {
    const research = "agent:research:otter-mail:existing";
    expect(canRunChat(gateway([]), research)).toBe(true);

    const off = gateway(["research"]);
    expect(off.models.map((m) => m.slug)).toEqual(["main", "research"]);
    expect(enabledModels(off).map((m) => m.slug)).toEqual(["main"]);
    expect(startingModel(off)).toBe("main");
    expect(canRunChat(off, research)).toBe(false);
    expect(agentNameOf({ providers: [off], others: [] }, "gw", "research")).toBe("Research");

    const allOff = gateway(["main", "research"]);
    expect(canStartChat(allOff)).toBe(false);
    expect(canRunChat(allOff, null)).toBe(false);
    expect(canStartChat(gateway(["main"]))).toBe(true);
    expect(startingModel(gateway(["main"]))).toBe("research");
  });
});

describe("a chat's agent by name", () => {
  it("names one this device can't run, from the account", () => {
    const agents = { providers: [], others: [{ id: "cc", name: "Claude", kind: "claude" }] };
    expect(agentNameOf(agents, "cc", null)).toBe("Claude");
    expect(agentNameOf(agents, "gone", null)).toBe("Removed agent");
    expect(agentNameOf(agents, "gone", "main")).toBe("Removed agent");
  });
});

describe("resolving a chat's bound agent", () => {
  const state: ProvidersState = {
    selected: "gateway-b",
    kinds: [{ kind: "openclaw", name: "OpenClaw" }],
    others: [],
    providers: [
      {
        ...gateway([]),
        id: "gateway-a",
        name: "Gateway A",
        liveBrowser: true,
      },
      {
        ...gateway([]),
        id: "gateway-b",
        name: "Gateway B",
        liveBrowser: false,
      },
    ],
  };

  it("keeps an unloaded chat's bound provider and liveBrowser capability even when another gateway is selected", () => {
    const resolved = resolveChatProvider(state, {
      provider: "gateway-a",
      sessionId: "agent:main:otter-mail:session-a",
      turns: [],
      loaded: false,
    });
    expect(resolved.id).toBe("gateway-a");
    expect(resolved.provider?.id).toBe("gateway-a");
    expect(resolved.provider?.liveBrowser).toBe(true);
    expect(resolved.name).toBe("Gateway A");
  });

  it("uses the chat's bound provider whenever a sessionId is present even with empty turns", () => {
    const resolved = resolveChatProvider(state, {
      provider: "gateway-a",
      sessionId: "agent:main:otter-mail:session-a",
      turns: [],
      loaded: true,
    });
    expect(resolved.id).toBe("gateway-a");
    expect(resolved.provider?.liveBrowser).toBe(true);
  });

  it("falls back to the selected default only for blank chats without a session", () => {
    const blank = resolveChatProvider(state, {
      provider: "gateway-a",
      sessionId: null,
      turns: [],
      loaded: true,
    });
    expect(blank.id).toBe("gateway-b");
    expect(blank.provider?.liveBrowser).toBe(false);

    const missing = resolveChatProvider(state, undefined);
    expect(missing.id).toBe("gateway-b");
  });

  it("never falls back to the selected gateway when a session-bound chat has an empty provider", () => {
    const orphaned = resolveChatProvider(state, {
      provider: "",
      sessionId: "agent:main:otter-mail:session-a",
      turns: [],
      loaded: false,
    });
    expect(orphaned.id).toBeNull();
    expect(orphaned.provider).toBeUndefined();
  });
});
