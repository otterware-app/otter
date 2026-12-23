import * as S from "effect/Schema";
import { storedMutation } from "@otter/runtime/identity/outbox";
import * as Effect from "effect/Effect";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vite-plus/test";

import type { AgentScheduledTasks } from "@otter/contracts/scheduled";
import hermes from "../../../../extensions/hermes/core/index.ts";
import { hermesAgent } from "../../../../extensions/hermes/core/hermes.ts";
import openclaw from "../../../../extensions/openclaw/core/index.ts";
import varys from "../../../../extensions/varys/core/index.ts";
import { agentOf } from "@otter/extension-agents/core/providers";
import { getAgentEntry } from "@otter/extension-agents/core/settings";
import { mutate, syncAccountData } from "@otter/runtime/identity/account-sync";
import { SESSION_SECRET, signInWithSession } from "@otter/runtime/identity/otter-account";
import { startCore } from "../testing.ts";
import type { Platform } from "@otter/runtime/platform";
import { gate, answering } from "@otter/runtime/testing";

const readMutation = S.decodeUnknownSync(storedMutation);
const user = (id: string) => ({ id, email: `${id}@example.test`, name: null, picture: null });
const cleanups: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function fixture(count = 1) {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  const sockets: string[] = [];
  vi.stubGlobal(
    "WebSocket",
    class {
      static OPEN = 1;
      readyState = 0;
      constructor(url: string) {
        sockets.push(url);
      }
      addEventListener() {}
      close() {}
    },
  );
  const requests: { host: string; path: string; auth: string | null }[] = [];
  const intercept = vi.fn<(url: URL) => Promise<Response | void>>();
  vi.stubGlobal("fetch", async (input: string | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const auth = request.headers.get("authorization");
    if (url.pathname === "/v1/me") return Response.json({ user: user(auth!.slice(7)) });
    requests.push({ host: url.host, path: url.pathname, auth });
    const reply = await intercept(url);
    if (reply) return reply;
    if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "fixture" }] });
    if (url.pathname === "/api/jobs") return Response.json({ jobs: [] });
    if (url.pathname === "/.well-known/varys")
      return Response.json({
        id: "agent-1",
        name: "Fixture",
        machine: "Test",
        colour: "accent",
        icon: "bot",
        incarnation: "test",
        version: "1",
        protocol: { major: 1, minor: 0 },
      });
    if (url.pathname === "/api/v1/pairing/app")
      return Response.json({
        agentId: "agent-1",
        grant: {},
        token: "private-grant",
      });
    if (url.pathname === "/v1/agent-channels")
      return Response.json({
        channel: { id: "new-channel" },
        token: "private-channel",
        relayUrl: "https://relay.example.test",
      });
    return Response.json({});
  });
  const database = new DatabaseSync(":memory:");
  cleanups.push(() => database.close());
  const secrets = new Map([[SESSION_SECRET, JSON.stringify({ token: "a", user: user("a") })]]);
  const host = {
    kind: "desktop",
    google: { cancelSignIn: () => {} },
    database: () => database,
    relayUrl: "https://relay.example.test",
    relaySession: "bearer",
    onResume: () => () => {},
    log: vi.fn(),
    broadcast: vi.fn(),
    files: { read: async () => null, list: async () => [], write: async () => {} },
    secrets: {
      get: async (name: string) => secrets.get(name) ?? null,
      set: async (name: string, value: string) => void secrets.set(name, value),
      delete: async (name: string) => void secrets.delete(name),
    },
  } as unknown as Platform;
  const create = vi.spyOn(hermesAgent, "create");
  const core = await startCore(host, [hermes, openclaw, varys], { modules: [] });
  cleanups.push(core.shutdown);
  const seed = async (id: string, name = id) => {
    await Effect.runPromise(
      mutate([
        {
          op: "agent.set",
          id,
          name,
          kind: "hermes",
          addedAt: Number(id),
          settings: { baseUrl: `https://${name}.test/v1` },
        },
        { op: "secret.set", agent: id, name: "key", value: `key-${name}` },
      ]),
    );
    await Effect.runPromise(agentOf(id));
  };
  for (let n = 1; n <= count; n++) await seed(String(n));
  const queued = () =>
    database
      .prepare("SELECT mutation FROM agent_outbox ORDER BY id")
      .all()
      .map(({ mutation }) => readMutation(JSON.parse(String(mutation))));
  const connect = (agent = "1", apiKey = "replacement", baseUrl = "https://new.test") =>
    core.invoke("agent:connectHermes", { agent, apiKey, baseUrl });
  const list = () => core.invoke("agent:scheduled") as Promise<AgentScheduledTasks[]>;
  const restart = async (id: string) => {
    await core.invoke("agent:updateSettings", { [id]: { enabled: false } });
    await core.invoke("agent:updateSettings", { [id]: { enabled: true } });
  };
  return {
    core,
    host,
    sockets,
    requests,
    intercept,
    secrets,
    create,
    queued,
    seed,
    connect,
    list,
    restart,
  };
}

it.each(["reconnected", "removed", "restarted", "edited"])(
  "skips a queued agent that was %s while four others were listing tasks",
  async (change) => {
    const { core, connect, list, requests, intercept, create, restart } = await fixture(5);
    const blocked = gate();
    const release = gate();
    let active = 0;
    intercept.mockImplementation(async ({ pathname }) => {
      if (pathname !== "/api/jobs") return;
      if (++active === 4) blocked.resolve();
      await release.promise;
    });
    const listing = list();
    await blocked.promise;
    expect(active).toBe(4);
    if (change === "reconnected") await connect("5");
    if (change === "removed") await core.invoke("agent:remove", { provider: "5" });
    if (change === "restarted") await restart("5");
    if (change === "edited")
      await Effect.runPromise(
        mutate([{ op: "agent.set", id: "5", kind: "hermes", settings: { model: "changed" } }]),
      );
    const made = create.mock.calls.length;
    requests.length = 0;
    release.resolve();
    expect((await listing).map((agent) => agent.provider)).toEqual(["1", "2", "3", "4"]);
    expect(requests.filter(({ host }) => host === "5.test")).toEqual([]);
    expect(create).toHaveBeenCalledTimes(made);
    if (change === "reconnected") {
      await list();
      expect(requests).toContainEqual({
        host: "new.test",
        path: "/api/jobs",
        auth: "Bearer replacement",
      });
      expect(requests).toContainEqual({
        host: "new.test",
        path: "/health/detailed",
        auth: "Bearer replacement",
      });
    }
  },
);

it("drops completed results and late failures when their providers change before the list returns", async () => {
  const { list, intercept, restart, connect, host } = await fixture(5);
  const firstDone = gate();
  const release = gate();
  intercept.mockImplementation(async ({ host, pathname }) => {
    if (pathname !== "/api/jobs" || host === "1.test") return;
    if (host === "5.test") firstDone.resolve();
    await release.promise;
    if (host === "2.test") throw new Error("old gateway error");
  });
  const listing = list();
  await firstDone.promise;
  await connect("1");
  await restart("2");
  release.resolve();
  expect((await listing).map((agent) => agent.provider)).toEqual(["3", "4", "5"]);
  expect(host.log).not.toHaveBeenCalledWith(
    "error",
    "agent",
    expect.stringContaining("scheduled tasks"),
    expect.anything(),
  );
});

it.each(["a", "b"])(
  "drops the entire queue when a new sign-in takes over (%s)",
  async (account) => {
    const { list, intercept, requests, seed } = await fixture(5);
    const blocked = gate();
    const release = gate();
    let active = 0;
    intercept.mockImplementation(async ({ pathname }) => {
      if (pathname !== "/api/jobs") return;
      if (++active === 4) blocked.resolve();
      await release.promise;
    });
    const listing = list();
    await blocked.promise;
    await Effect.runPromise(signInWithSession(account));
    if (account === "b") await seed("5", "replacement");
    await vi.advanceTimersByTimeAsync(1);
    requests.length = 0;
    release.resolve();
    expect(await listing).toEqual([]);
    expect(requests).toEqual([]);
  },
);

it.each(["restart", "other account", "same account", "edited", "newer key", "late error"])(
  "rejects a stale Hermes probe after %s without changing or refreshing the replacement",
  async (change) => {
    const { intercept, connect, queued, seed, restart, requests, secrets } = await fixture();
    if (change === "newer key") await connect("1", "first");
    const probing = gate();
    const release = gate();
    intercept.mockImplementation(async ({ host, pathname }) => {
      if (host !== "stale.test" || pathname !== "/v1/models") return;
      probing.resolve();
      await release.promise;
      if (change === "late error") throw new Error("private probe failure");
    });
    const stale = expect(connect("1", "stale-key", "https://stale.test")).rejects.toThrow(
      /agent changed/i,
    );
    await probing.promise;
    await vi.advanceTimersByTimeAsync(0);
    if (change === "other account") {
      await Effect.runPromise(signInWithSession("b"));
      await seed("1", "other");
    } else if (change === "same account") await Effect.runPromise(signInWithSession("a"));
    else if (change === "edited")
      await Effect.runPromise(
        mutate([{ op: "agent.set", id: "1", kind: "hermes", settings: { model: "changed" } }]),
      );
    else if (change === "newer key") await connect();
    else await restart("1");
    await vi.advanceTimersByTimeAsync(0);
    const previous = Effect.runSync(getAgentEntry("1"));
    const key = secrets.get("agent:1:key");
    const outbox = queued();
    requests.length = 0;
    release.resolve();
    await stale;
    expect(Effect.runSync(getAgentEntry("1"))).toEqual(previous);
    expect(secrets.get("agent:1:key")).toBe(key);
    expect(queued()).toEqual(outbox);
    expect(requests).toEqual([]);
  },
);

it("keeps the previous URL and masks a key that could not be persisted", async () => {
  const { host, connect, queued, requests, list } = await fixture();
  const before = queued();
  vi.spyOn(host.secrets, "set").mockRejectedValueOnce(new Error("locked"));
  await expect(connect()).rejects.toThrow(/locked/);
  expect(Effect.runSync(getAgentEntry("1"))?.settings).toMatchObject({
    baseUrl: "https://1.test/v1",
  });
  expect(queued()).toEqual(before);
  expect(await list()).toEqual([]);
  expect(requests.filter(({ auth }) => auth === "Bearer key-1")).toEqual([]);
  await connect();
  expect((await list()).map((agent) => agent.provider)).toEqual(["1"]);
});

it("does not give a new Hermes key to a caller holding the old endpoint", async () => {
  const { connect, requests } = await fixture();
  const before = await Effect.runPromise(agentOf("1"));
  await connect();
  requests.length = 0;
  await Effect.runPromise(before.provider.schedules!.list(before.settings));
  expect(requests.filter(({ host }) => host === "1.test")).toEqual([]);
});

it("keeps a credential unreadable if the provider stops during persistence", async () => {
  const { host, secrets, connect, restart, list, queued, requests } = await fixture();
  const writing = gate();
  const release = gate();
  vi.spyOn(host.secrets, "set").mockImplementationOnce(async (name, value) => {
    secrets.set(name, value);
    writing.resolve();
    await release.promise;
  });
  const pending = connect();
  await writing.promise;
  await restart("1");
  expect(await list()).toEqual([]);
  const outbox = queued();
  release.resolve();
  await expect(pending).rejects.toThrow(/agent changed/i);
  expect(Effect.runSync(getAgentEntry("1"))?.settings).toMatchObject({
    baseUrl: "https://1.test/v1",
  });
  expect(queued()).toEqual(outbox);
  expect(await list()).toEqual([]);
  expect(requests.filter(({ host }) => host === "1.test")).toEqual([]);
});

it("replaces OpenClaw credentials with a device-only setup code and clears the old token", async () => {
  const { core, secrets, queued } = await fixture(0);
  await Effect.runPromise(
    mutate([
      { op: "agent.set", id: "gateway", kind: "openclaw", name: "Gateway" },
      { op: "secret.set", agent: "gateway", name: "token", value: "old" },
    ]),
  );
  secrets.set("agent:gateway:device-token", "paired");
  const code = btoa(JSON.stringify({ url: "wss://new.test", bootstrapToken: "device-only" }));
  await core.invoke("agent:connectOpenClaw", { agent: "gateway", code });
  expect(Effect.runSync(getAgentEntry("gateway"))?.settings).toMatchObject({
    url: "wss://new.test",
  });
  expect(secrets.has("agent:gateway:token")).toBe(false);
  expect(secrets.has("agent:gateway:device-token")).toBe(false);
  expect(secrets.get("agent:gateway:bootstrap-token")).toBe("device-only");
  expect(JSON.stringify(queued())).not.toContain("device-only");
});

it.each(["restart", "failed write"])(
  "rejects an interrupted OpenClaw setup after %s",
  async (change) => {
    const { core, host, sockets, queued, restart } = await fixture(0);
    await Effect.runPromise(
      mutate([{ op: "agent.set", id: "gateway", kind: "openclaw", name: "Gateway" }]),
    );
    const writing = gate();
    const release = gate();
    vi.spyOn(host.secrets, "set").mockImplementationOnce(async () => {
      writing.resolve();
      await release.promise;
      if (change === "failed write") throw new Error("locked");
    });
    const pending = core.invoke("agent:connectOpenClaw", {
      agent: "gateway",
      url: "wss://new.test",
      token: "new-token",
    });
    await writing.promise;
    if (change === "restart") await restart("gateway");
    const outbox = queued();
    release.resolve();
    await expect(pending).rejects.toThrow(change === "restart" ? /agent changed/i : /locked/);
    expect(Effect.runSync(getAgentEntry("gateway"))?.settings).not.toHaveProperty("url");
    expect(queued()).toEqual(outbox);
    expect(sockets).not.toContain("wss://new.test");
  },
);

it.each(["restart", "failed write", "paired"])(
  "keeps a varys grant with its device and provider after %s",
  async (change) => {
    const { core, host, intercept, requests, secrets, queued, restart } = await fixture(0);
    await Effect.runPromise(
      mutate([{ op: "agent.set", id: "grant", kind: "varys", name: "Grant" }]),
    );
    const pairing = gate();
    const release = gate();
    intercept.mockImplementation(async ({ pathname }) => {
      if (pathname !== "/api/v1/pairing/app") return;
      pairing.resolve();
      await release.promise;
    });
    if (change === "failed write")
      vi.spyOn(host.secrets, "set").mockRejectedValueOnce(new Error("locked"));
    const pending = core.invoke("agent:connectVarys", {
      agent: "grant",
      address: "https://varys.test",
      code: "test-code",
    });
    await pairing.promise;
    if (change === "restart") await restart("grant");
    const outbox = queued();
    release.resolve();
    if (change === "paired") {
      await pending;
      expect(Effect.runSync(getAgentEntry("grant"))?.settings).toMatchObject({
        address: "https://varys.test",
        agentId: "agent-1",
        relayChannel: "new-channel",
      });
      expect(secrets.get("agent:grant:token")).toBe("private-grant");
      expect(JSON.stringify(queued())).not.toContain("private-grant");
      expect(requests).toContainEqual({
        host: "varys.test",
        path: "/api/v1/me/relay",
        auth: "Bearer private-grant",
      });
      await core.invoke("agent:disconnectVarys", { agent: "grant" });
      expect(Effect.runSync(getAgentEntry("grant"))?.settings).toMatchObject({
        address: "",
        agentId: "",
        relayChannel: "",
      });
      expect(secrets.has("agent:grant:token")).toBe(false);
    } else {
      await expect(pending).rejects.toThrow(change === "restart" ? /agent changed/i : /locked/);
      expect(Effect.runSync(getAgentEntry("grant"))?.settings).not.toHaveProperty("address");
      expect(secrets.has("agent:grant:token")).toBe(false);
      expect(queued()).toEqual(outbox);
      expect(requests.some(({ path }) => path === "/v1/agent-channels")).toBe(false);
    }
  },
);

it.each(["restart", "reconnect", "same account", "other account", "late error"])(
  "leaves the replacement intact when removal finishes after %s",
  async (change) => {
    const { core, host, connect, seed, restart, secrets, queued } = await fixture();
    if (change === "reconnect") await connect("1", "first");
    const { provider } = await Effect.runPromise(agentOf("1"));
    const removing = gate();
    const release = gate();
    provider.remove = answering(async () => {
      removing.resolve();
      await release.promise;
      if (change === "late error") throw new Error("old agent failed");
    });
    const pending = expect(core.invoke("agent:remove", { provider: "1" })).rejects.toThrow(
      /changed/i,
    );
    await removing.promise;
    if (change === "reconnect") await connect();
    else if (change === "same account") await Effect.runPromise(signInWithSession("a"));
    else if (change === "other account") {
      await Effect.runPromise(signInWithSession("b"));
      await seed("1", "other");
    } else await restart("1");
    await vi.advanceTimersByTimeAsync(0);
    const replacement = await Effect.runPromise(agentOf("1"));
    const previous = Effect.runSync(getAgentEntry("1"));
    const key = secrets.get("agent:1:key");
    const outbox = queued();
    vi.mocked(host.broadcast).mockClear();
    release.resolve();
    await pending;
    expect((await Effect.runPromise(agentOf("1"))).provider).toBe(replacement.provider);
    expect(Effect.runSync(getAgentEntry("1"))).toEqual(previous);
    expect(secrets.get("agent:1:key")).toBe(key);
    expect(queued()).toEqual(outbox);
    expect(host.broadcast).not.toHaveBeenCalledWith("agent:providersChanged", expect.anything());
  },
);

it("forgets legacy device credentials with the removal and no extra outbox entries", async () => {
  const { core, secrets, queued, host } = await fixture(0);
  await Effect.runPromise(
    mutate([{ op: "agent.set", id: "gateway", kind: "openclaw", name: "Gateway" }]),
  );
  const names = ["token", "device-token", "device-key", "bootstrap-token"];
  for (const name of names) secrets.set(`agent:gateway:${name}`, "legacy");
  const deleted = vi.spyOn(host.secrets, "delete");
  const removing = core.invoke("agent:remove", { provider: "gateway" });
  await vi.advanceTimersByTimeAsync(1);
  await removing;
  expect(Effect.runSync(getAgentEntry("gateway"))).toBeUndefined();
  for (const name of names) expect(secrets.has(`agent:gateway:${name}`)).toBe(false);
  expect(deleted).toHaveBeenCalledTimes(names.length);
  expect(queued().map((mutation) => mutation.op)).toEqual(["agent.set", "agent.remove"]);
});

it("keeps a replacement connection when the old removal is inside a keychain delete", async () => {
  const { core, host, connect, restart, secrets, queued } = await fixture();
  const deleting = gate();
  const release = gate();
  vi.spyOn(host.secrets, "delete").mockImplementationOnce(async (name) => {
    deleting.resolve();
    await release.promise;
    secrets.delete(name);
  });
  const removed = expect(core.invoke("agent:remove", { provider: "1" })).rejects.toThrow(
    /changed/i,
  );
  await deleting.promise;
  await restart("1");
  const pending = connect();
  await vi.advanceTimersByTimeAsync(1);
  release.resolve();
  await vi.advanceTimersByTimeAsync(1);
  await Promise.all([removed, pending]);
  expect(Effect.runSync(getAgentEntry("1"))?.settings).toMatchObject({
    baseUrl: "https://new.test/v1",
  });
  expect(secrets.get("agent:1:key")).toBe("replacement");
  expect(queued().some(({ op }) => op === "agent.remove")).toBe(false);
});

it("does not continue a remote removal in a new account with the same agent ids", async () => {
  const { core, host, seed, intercept, secrets, queued } = await fixture(2);
  await core.invoke("agent:providers");
  const removing = gate();
  const release = gate();
  const { provider } = await Effect.runPromise(agentOf("1"));
  provider.remove = answering(async () => {
    removing.resolve();
    await release.promise;
  });
  intercept.mockImplementation(async ({ pathname }) => {
    if (pathname === "/v1/agent-sync")
      return Response.json({
        lastMutationId: queued().length,
        version: 1,
        more: false,
        changes: [
          { key: "agent/1", value: null },
          { key: "agent/2", value: null },
        ],
      });
  });
  const sync = Effect.runPromise(syncAccountData());
  await vi.advanceTimersByTimeAsync(1);
  await sync;
  await removing.promise;
  await Effect.runPromise(signInWithSession("b"));
  await seed("1", "other");
  await seed("2", "another");
  await vi.advanceTimersByTimeAsync(1);
  const first = await Effect.runPromise(agentOf("1"));
  const second = await Effect.runPromise(agentOf("2"));
  const outbox = queued();
  vi.mocked(host.broadcast).mockClear();
  release.resolve();
  await vi.advanceTimersByTimeAsync(1);
  expect((await Effect.runPromise(agentOf("1"))).provider).toBe(first.provider);
  expect((await Effect.runPromise(agentOf("2"))).provider).toBe(second.provider);
  expect(secrets.get("agent:1:key")).toBe("key-other");
  expect(secrets.get("agent:2:key")).toBe("key-another");
  expect(queued()).toEqual(outbox);
  expect(host.broadcast).not.toHaveBeenCalledWith("agent:providersChanged", expect.anything());
});

it.each(["edit", "sign-in"])(
  "does not publish a slow settings view after a newer %s",
  async (change) => {
    const { core, host, queued } = await fixture();
    const { provider } = await Effect.runPromise(agentOf("1"));
    const reading = gate();
    const release = gate();
    vi.spyOn(provider, "settingsView").mockImplementationOnce(
      answering(async () => {
        reading.resolve();
        await release.promise;
        return { previous: true };
      }),
    );
    const first = core.invoke("agent:updateSettings", { "1": { model: "chosen" } });
    await reading.promise;
    if (change === "edit")
      await core.invoke("agent:updateSettings", { "1": { reasoningEffort: "high" } });
    else await Effect.runPromise(signInWithSession("a"));
    await vi.advanceTimersByTimeAsync(1);
    vi.mocked(host.broadcast).mockClear();
    release.resolve();
    if (change === "sign-in") {
      await expect(first).rejects.toThrow(/account changed/i);
      expect(host.broadcast).not.toHaveBeenCalledWith("agent:providersChanged", expect.anything());
    } else {
      const settings = { model: "chosen", reasoningEffort: "high" };
      expect(Effect.runSync(getAgentEntry("1"))?.settings).toMatchObject(settings);
      expect(await first).toMatchObject({ providers: [{ settings }] });
      expect(queued().slice(-2)).toEqual([
        { op: "agent.set", id: "1", kind: "hermes", settings: { model: "chosen" } },
        { op: "agent.set", id: "1", kind: "hermes", settings: { reasoningEffort: "high" } },
      ]);
      expect(host.broadcast).toHaveBeenCalledWith(
        "agent:providersChanged",
        expect.objectContaining({
          providers: [expect.objectContaining({ settings: expect.objectContaining(settings) })],
        }),
      );
    }
    expect(JSON.stringify(vi.mocked(host.broadcast).mock.calls)).not.toContain("previous");
  },
);
