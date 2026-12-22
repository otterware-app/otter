import { answering } from "@otter/runtime/testing";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import * as Deferred from "effect/Deferred";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const secrets = new Map<string, string>();
const database = new DatabaseSync(":memory:");
let user: { id: string } | null = { id: "u1" };
vi.mock("@otter/runtime/platform", () => ({
  platform: () => ({
    database: () => database,
    secrets: {
      get: async (name: string) => secrets.get(name) ?? null,
      set: async (name: string, value: string) => void secrets.set(name, value),
      delete: async (name: string) => void secrets.delete(name),
    },
  }),
}));
vi.mock("@otter/runtime/identity/otter-account", () => ({
  RelayError: Error,
  getOtterUser: () => user,
  onOtterAccountChange: () => {},
  relayRequest: () => new Promise(() => {}),
}));
vi.mock("@otter/runtime/events", () => ({ broadcast: vi.fn() }));
vi.mock("@otter/runtime/logger", () => ({ logger: { info: vi.fn(), failure: vi.fn() } }));

const made: {
  id: string;
  shutdown: ReturnType<typeof vi.fn>;
  delivered: ReturnType<typeof vi.fn>;
}[] = [];
const ready = async () => ({
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  models: [],
  model: null,
  sessions: true,
});
const hermes = {
  kind: "hermes",
  displayName: "Hermes",
  defaults: { enabled: true, model: "", baseUrl: "" },
  fields: { enabled: "boolean", model: "string", baseUrl: "string", off: "strings" },
  secrets: ["key"],
  create({ id }: { id: string }) {
    const provider = {
      id,
      shutdown: vi.fn(),
      delivered: vi.fn(),
      checkStatus: answering(ready),
      listSessions: () => Effect.succeed([]),
    };
    made.push(provider);
    return provider;
  },
};
const claude = {
  kind: "claude",
  displayName: "Claude",
  defaults: { enabled: true, model: "", binaryPath: "" },
  fields: { enabled: "boolean", model: "string", binaryPath: "string" },
  deviceFields: ["binaryPath"],
  create: () => ({ shutdown: vi.fn(), checkStatus: answering(ready) }),
};
/** A device that can't run Claude (the web, a phone). */
let withoutClaude = false;
vi.mock("@otter/runtime/extensions", () => ({
  registeredAgents: () =>
    new Map<string, unknown>(
      withoutClaude
        ? [["hermes", hermes]]
        : [
            ["hermes", hermes],
            ["claude", claude],
          ],
    ),
}));

const service = await import("@otter/extension-agents/core/providers");
const { agentDelivered } = await import("@otter/extension-agents/core/sessions");
const { getProviderSettings } = await import("@otter/extension-agents/core/settings");

const { accountDb } = await import("@otter/runtime/identity/account-sync");

afterEach(() => service.shutdownProviders());

beforeEach(async () => {
  Effect.runSync(accountDb);
  user = { id: "u1" };
  withoutClaude = false;
  secrets.clear();
  made.length = 0;
  database.exec("DELETE FROM agent_entries; DELETE FROM agent_outbox;");
});

describe("the agents you add", () => {
  it("refuses an agent belonging to another extension", async () => {
    const { id } = await Effect.runPromise(service.addAgent("hermes"));
    const { type } = await Effect.runPromise(service.agentOf(id));
    await expect(
      Effect.runPromise(service.extensionAgent(id, { ...type, kind: "claude" })),
    ).rejects.toThrow("Choose an agent of this kind");
    await expect(
      Effect.runPromise(service.extensionAgent(id, { ...type, create: (ctx) => type.create(ctx) })),
    ).rejects.toThrow("Choose an agent of this kind");
    expect((await Effect.runPromise(service.extensionAgent(id, type))).provider).toBe(
      (await Effect.runPromise(service.agentOf(id))).provider,
    );
  });
  it("starts with none, then adds as many of a kind as you like, each its own", async () => {
    expect(await Effect.runPromise(service.providersState())).toMatchObject({
      providers: [],
      selected: null,
    });
    const brokk = (await Effect.runPromise(service.addAgent("hermes"))).id;
    const { id: rata, state } = await Effect.runPromise(service.addAgent("hermes"));
    expect(state.providers.map((p) => [p.id, p.kind, p.name])).toEqual([
      [brokk, "hermes", "Hermes"],
      [rata, "hermes", "Hermes 2"],
    ]);
    expect(state.selected).toBe(brokk);

    await Effect.runPromise(
      service.updateProviderSettings({
        [brokk]: { name: " brokk ", baseUrl: "https://brokk.example" },
        [rata]: { name: "rata", baseUrl: "https://rata.example", unknown: "dropped" },
        selected: rata,
      }),
    );
    expect(await Effect.runPromise(service.agentSettings(brokk))).toMatchObject({
      baseUrl: "https://brokk.example",
    });
    expect(await Effect.runPromise(service.agentSettings(rata))).toMatchObject({
      baseUrl: "https://rata.example",
    });
    expect(await Effect.runPromise(service.agentSettings(rata))).not.toHaveProperty("unknown");
    const after = await Effect.runPromise(service.providersState());
    expect(after.providers.map((p) => p.name)).toEqual(["brokk", "rata"]);
    expect(after.selected).toBe(rata);

    expect((await Effect.runPromise(service.agentOf(brokk))).provider).not.toBe(
      (await Effect.runPromise(service.agentOf(rata))).provider,
    );
    expect(made.map((p) => p.id).sort()).toEqual([brokk, rata].sort());
  });

  it("creates a fresh provider after disabling the old one's work", async () => {
    const { id } = await Effect.runPromise(service.addAgent("hermes"));
    const { provider } = await Effect.runPromise(service.agentOf(id));
    await Effect.runPromise(service.updateProviderSettings({ [id]: { enabled: false } }));
    expect(provider.shutdown).toHaveBeenCalledOnce();
    await Effect.runPromise(service.updateProviderSettings({ [id]: { enabled: true } }));
    expect((await Effect.runPromise(service.agentOf(id))).provider).not.toBe(provider);
    expect(provider.shutdown).toHaveBeenCalledOnce();
  });

  it("removes one with its secrets, leaving the others", async () => {
    const brokk = (await Effect.runPromise(service.addAgent("hermes"))).id;
    const rata = (await Effect.runPromise(service.addAgent("hermes"))).id;
    secrets.set(`agent:${brokk}:key`, "sk-brokk");
    secrets.set(`agent:${rata}:key`, "sk-rata");
    const provider = (await Effect.runPromise(service.agentOf(brokk)))
      .provider as unknown as (typeof made)[number];

    const state = await Effect.runPromise(service.removeAgent(brokk));
    expect(state.providers.map((p) => p.id)).toEqual([rata]);
    expect(state.selected).toBe(rata);
    expect(provider.shutdown).toHaveBeenCalled();
    expect(secrets.has(`agent:${brokk}:key`)).toBe(false);
    expect(secrets.get(`agent:${rata}:key`)).toBe("sk-rata");
    await expect(Effect.runPromise(service.agentOf(brokk))).rejects.toThrow("isn't on this device");
  });

  it("keeps a list of strings sorted and once each, and drops one that isn't", async () => {
    const brokk = (await Effect.runPromise(service.addAgent("hermes"))).id;
    await Effect.runPromise(
      service.updateProviderSettings({ [brokk]: { off: ["ops", "main", "ops"] } }),
    );
    expect(await Effect.runPromise(service.agentSettings(brokk))).toMatchObject({
      off: ["main", "ops"],
    });
    await Effect.runPromise(service.updateProviderSettings({ [brokk]: { off: ["main", 3] } }));
    expect(await Effect.runPromise(service.agentSettings(brokk))).toMatchObject({
      off: ["main", "ops"],
    });
  });

  it("names the account's agents this device can't run, without running them", async () => {
    const cc = (await Effect.runPromise(service.addAgent("claude"))).id;
    await Effect.runPromise(
      service.updateProviderSettings({ [cc]: { name: "Claude on the Mac" } }),
    );
    withoutClaude = true;
    const state = await Effect.runPromise(service.providersState());
    expect(state.providers).toEqual([]);
    expect(state.others).toEqual([{ id: cc, name: "Claude on the Mac", kind: "claude" }]);
  });

  it("offers none to add while signed out", async () => {
    user = null;
    expect((await Effect.runPromise(service.providersState())).kinds).toEqual([]);
    await expect(Effect.runPromise(service.addAgent("hermes"))).rejects.toThrow("Sign in");
    user = { id: "u1" };
    expect((await Effect.runPromise(service.providersState())).kinds.map((k) => k.kind)).toEqual([
      "hermes",
      "claude",
    ]);
  });
});

describe("a delivery", () => {
  it("has each agent that's on catch up, on the session it names", async () => {
    const brokk = (await Effect.runPromise(service.addAgent("hermes"))).id;
    const rata = (await Effect.runPromise(service.addAgent("hermes"))).id;
    await Effect.runPromise(service.updateProviderSettings({ [rata]: { enabled: false } }));
    await Effect.runPromise(agentDelivered("agent:main:otter:plan", "finished"));
    const provider = async (id: string) =>
      (await Effect.runPromise(service.agentOf(id))).provider as unknown as (typeof made)[number];
    expect((await provider(brokk)).delivered).toHaveBeenCalledWith(
      expect.anything(),
      "agent:main:otter:plan",
      "finished",
    );
    expect((await provider(rata)).delivered).not.toHaveBeenCalled();
  });
});

describe("following the account", () => {
  it("shares the agents, and keeps each device's own fields to that device", async () => {
    const cc = (await Effect.runPromise(service.addAgent("claude"))).id;
    await Effect.runPromise(
      service.updateProviderSettings({ [cc]: { model: "opus", binaryPath: "/opt/claude" } }),
    );

    const { entries } = await import("@otter/runtime/identity/account-sync");
    expect(Effect.runSync(entries("agent/", S.Json)).map(({ value }) => value)).toMatchObject([
      { id: cc, kind: "claude", settings: { model: "opus" } },
    ]);
    expect(Effect.runSync(entries("agent-device/", S.Json)).map(({ value }) => value)).toEqual([
      { binaryPath: "/opt/claude" },
    ]);
    expect(Effect.runSync(getProviderSettings).agents[0]?.settings).toEqual({
      model: "opus",
      binaryPath: "/opt/claude",
    });
  });

  it("sends a key as the account's, and the agent's removal with it", async () => {
    const brokk = (await Effect.runPromise(service.addAgent("hermes"))).id;
    await Effect.runPromise(
      (await import("@otter/extension-agents/core/settings"))
        .agentSecrets(brokk)
        .set("key", "sk-brokk"),
    );
    expect(secrets.get(`agent:${brokk}:key`)).toBe("sk-brokk");
    const queued = () =>
      database
        .prepare("SELECT mutation FROM agent_outbox ORDER BY id")
        .all()
        .map((row) => JSON.parse(String(row.mutation)).op);
    expect(queued()).toEqual(["agent.set", "select", "secret.set"]);

    await Effect.runPromise(service.removeAgent(brokk));
    expect(secrets.has(`agent:${brokk}:key`)).toBe(false);
    expect(queued()).toContain("agent.remove");
  });
});

describe("provider lifetimes", () => {
  it("keeps both agents and their names when two windows add at once", async () => {
    await Promise.all([
      Effect.runPromise(service.addAgent("hermes")),
      Effect.runPromise(service.addAgent("hermes")),
    ]);
    expect(Effect.runSync(getProviderSettings).agents.map((agent) => agent.name)).toEqual([
      "Hermes",
      "Hermes 2",
    ]);
  });

  it("cannot publish a provider probe that finishes after shutdown", async () => {
    const id = (await Effect.runPromise(service.addAgent("hermes"))).id;
    const provider = (await Effect.runPromise(service.agentOf(id))).provider;
    const started = Deferred.makeUnsafe<void>();
    const finish = Deferred.makeUnsafe<Awaited<ReturnType<typeof ready>>>();
    vi.spyOn(provider, "checkStatus").mockImplementation(() => {
      Deferred.doneUnsafe(started, Effect.void);
      return Deferred.await(finish) as never;
    });
    const check = Effect.runPromise(service.refreshProvider(id));
    await Effect.runPromise(Deferred.await(started));
    service.shutdownProviders();
    const { broadcast } = await import("@otter/runtime/events");
    vi.mocked(broadcast).mockClear();
    Deferred.doneUnsafe(finish, Effect.succeed(await ready()));
    await check;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(broadcast).not.toHaveBeenCalled();
  });

  it("never recursively probes an unreachable provider when publishing its state", async () => {
    const id = (await Effect.runPromise(service.addAgent("hermes"))).id;
    const provider = (await Effect.runPromise(service.agentOf(id))).provider;
    const status = vi
      .spyOn(provider, "checkStatus")
      .mockReturnValue(Effect.fail(new Error("offline")));
    await Effect.runPromise(service.refreshProvider(id));
    expect(status).toHaveBeenCalledTimes(1);
  });
});
