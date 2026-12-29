import { testClock, mockHttp, mockTransport } from "@otter/runtime/testing";
import { readSyncRequest } from "../fake/relay.ts";
import * as Effect from "effect/Effect";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vite-plus/test";
import type { AgentSyncRequest } from "@otter/contracts/agent-sync";

import { gatewayConnectionProvider } from "@otter/extension-agents/core/connections";
import type { AgentContext, ChatProvider } from "@otter/contracts/agent-provider";
import { deliveredChatId } from "@otter/contracts/chats";
import { importLocalAgentData } from "@otter/extension-agents/core/local-import";
import { scriptedAgent } from "../fake/agent.ts";
import {
  accountDataId,
  deviceId,
  mutate,
  syncAccountData,
  readAgentSecret,
  commitSecrets,
} from "@otter/runtime/identity/account-sync";
import {
  cancelSignIn,
  getOtterUser,
  onOtterAccountChange,
  relayRequest,
  SESSION_SECRET,
  signInWithSession,
} from "@otter/runtime/identity/otter-account";
import { startCore, type Core } from "../testing.ts";
import type { CoreExtension } from "@otter/runtime/extensions";
import type { Platform } from "@otter/runtime/platform";
import { followUiPreferences } from "@otter/runtime/modules";
import { gate } from "@otter/runtime/testing";
import { makeAgentChannel } from "@otter/extension-agents/core/channels";

const user = (id: string) => ({ id, email: `${id}@example.test`, name: null, picture: null });
const session = (id: string) => JSON.stringify({ token: id, user: user(id) });
const cleanups: (() => void | Promise<void>)[] = [];
const legacy = new TextEncoder().encode(
  JSON.stringify({
    agents: [
      { id: "broken", name: "", kind: "fixture" },
      { id: "legacy", name: "Previous", kind: "fixture" },
    ],
  }),
);

let time: Awaited<ReturnType<typeof testClock>>;

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
  vi.unstubAllGlobals();
});

async function fixture(beforeSignOut?: () => Promise<void>) {
  time = await testClock();
  cleanups.push(time.close);
  vi.stubGlobal(
    "WebSocket",
    class {
      static OPEN = 1;
      readyState = 0;
      addEventListener() {}
      close() {}
    },
  );
  const exchanges: AgentSyncRequest[] = [];
  mockHttp(async (input: string | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    switch (new URL(request.url).pathname) {
      case "/v1/me":
        return Response.json({
          user: user(request.headers.get("authorization")?.slice(7) ?? "web"),
        });
      case "/v1/agent-sync": {
        const body = readSyncRequest(await request.json());
        exchanges.push(body);
        return Response.json({
          lastMutationId: body.mutations.at(-1)?.id ?? 0,
          version: 1,
          changes: [],
          more: false,
        });
      }
      case "/v1/auth/sign-out":
        await beforeSignOut?.();
        return Response.json({ success: true });
      default:
        return Response.json({}, { status: 401 });
    }
  });
  const database = new DatabaseSync(":memory:");
  cleanups.push(() => database.close());
  const secrets = new Map([[SESSION_SECRET, session("a")]]);
  const broadcast = vi.fn();
  const host = {
    kind: "desktop",
    google: { cancelSignIn: () => {} },
    database: () => database,
    relayUrl: "https://relay.example.test",
    relaySession: "bearer",
    onResume: () => () => {},
    log: vi.fn(),
    broadcast,
    files: { read: async () => null, list: async () => [], write: async () => {} },
    secrets: {
      get: async (name: string) => secrets.get(name) ?? null,
      set: async (name: string, value: string) => void secrets.set(name, value),
      delete: async (name: string) => void secrets.delete(name),
    },
  } as unknown as Platform;
  const create = vi.fn(({ id }: AgentContext) => ({
    ...scriptedAgent(id, "fixture"),
    shutdown: vi.fn(),
  }));
  const extension: CoreExtension = {
    manifest: {
      id: "fixture",
      name: "Fixture",
      apiVersion: 1,
      contributes: {
        agentTypes: [{ id: "fixture", title: "Fixture" }],
        connectionProviders: [{ id: "fixture", title: "Fixture" }],
      },
      description: "",
      dataUse: "",
    },
    activate: ({ registerAgent, registerConnectionProvider }) => {
      registerConnectionProvider(
        gatewayConnectionProvider({ kind: "fixture", displayName: "Fixture" }),
      );
      registerAgent({
        kind: "fixture",
        displayName: "Fixture",
        defaults: { enabled: true, model: "" },
        fields: {},
        secrets: ["key", "pairing"],
        deviceSecrets: ["pairing"],
        create,
      });
    },
  };
  const open = async () => {
    const core = await startCore(host, [extension], { modules: [], context: time.context });
    cleanups.push(core.shutdown);
    return core;
  };
  const core = await open();
  await time.run(
    mutate([
      { op: "agent.set", id: "first", name: "Private agent", kind: "fixture", addedAt: 1 },
      { op: "select", id: "first" },
      { op: "secret.set", agent: "first", name: "key", value: "private" },
      { op: "chat.set", chat: { id: "old", title: "Private", provider: "first", createdAt: 1 } },
      { op: "turns", chat: "old", put: [{ id: "t", role: "user", text: "private" }], order: ["t"] },
    ]),
  );
  expect(await core.invoke("agent:providers")).toMatchObject({ selected: "first" });
  expect(await core.invoke("chats:get", { id: "old" })).toMatchObject({ title: "Private" });
  const queued = () => database.prepare("SELECT mutation FROM agent_outbox ORDER BY id").all();
  return { core, open, host, secrets, create, broadcast, queued, exchanges };
}

async function expectEmpty(core: Core) {
  expect(await core.invoke("chats:get", { id: "old" })).toBeNull();
  expect(await core.invoke("chats:list")).toMatchObject({ chats: [] });
  expect(await core.invoke("chats:search", { query: "private" })).toEqual([]);
  expect(await core.invoke("agent:providers")).toMatchObject({
    providers: [],
    selected: null,
    others: [],
  });
}

it("reads and adopts partial synced chats without rewriting their missing fields", async () => {
  const { core, queued } = await fixture();
  const owner = accountDataId();
  const pending = queued();
  const chat = {
    id: "old",
    provider: "first",
    title: "Private",
    createdAt: 1,
    updatedAt: 1,
    device: null,
    sessionId: null,
    lastResponseId: null,
    sessionOwned: false,
    tabs: [],
  };
  const turns = [{ id: "t", role: "user", text: "private" }];
  expect(await core.invoke("chats:list", { owner })).toMatchObject({ chats: [chat] });
  expect(await core.invoke("chats:get", { id: "old", owner })).toEqual({ ...chat, turns });
  expect(queued()).toEqual(pending);
  await time.run(
    mutate([
      { op: "chat.set", chat: { id: "other", title: "Later", provider: "first", createdAt: 2 } },
    ]),
  );
  expect(await core.invoke("chats:adopt", { owner, from: "other", into: "old" })).toEqual({
    ...chat,
    updatedAt: 2,
    turns,
  });
  expect(await core.invoke("chats:get", { id: "other", owner })).toBeNull();
});

it("tells an agent which chats of its sessions were deleted", async () => {
  const { core, create } = await fixture();
  const { chatDeleted } = create.mock.calls[0]![0];
  const session = "agent:pine:otter-mail:opened";
  const id = deliveredChatId("first", session);
  expect(await time.run(chatDeleted(session))).toBe(false);
  await time.run(mutate([{ op: "chat.set", chat: { id, title: "Opened", provider: "first" } }]));
  expect(await time.run(chatDeleted(session))).toBe(false);
  await time.run(mutate([{ op: "chat.delete", id }]));
  expect(await time.run(chatDeleted(session))).toBe(true);
  expect(await core.invoke("chats:get", { id })).toBeNull();
});

it("lists each configured gateway without opening a new provider or reading its secret", async () => {
  const { core, host, create } = await fixture();
  await time.run(
    mutate([{ op: "agent.set", id: "second", name: "Second", kind: "fixture", addedAt: 2 }]),
  );
  const owner = accountDataId();
  const started = create.mock.calls.length;
  const getSecret = vi.spyOn(host.secrets, "get");
  const rows = await core.invoke("connections:list", { owner });
  expect(rows).toMatchObject([
    {
      id: "fixture:first",
      source: "agent",
      provider: "fixture",
      label: "Private agent",
      resources: [{ kind: "agent", enabled: true }],
    },
    {
      id: "fixture:second",
      source: "agent",
      provider: "fixture",
      label: "Second",
      resources: [{ kind: "agent", enabled: true }],
    },
  ]);
  expect(JSON.stringify(rows)).not.toContain("private");
  expect(getSecret).not.toHaveBeenCalled();
  expect(create).toHaveBeenCalledTimes(started);
  await core.invoke("otter:signOut");
  await expect(core.invoke("connections:list", { owner })).rejects.toThrow("Otter account changed");
  expect(await core.invoke("connections:list")).toEqual([]);
});

it("isolates an expired account before the next account's realtime connection opens", async () => {
  const { core, create, broadcast, secrets, exchanges, queued } = await fixture();
  await time.run(syncAccountData());
  await time.run(mutate([{ op: "chat.set", chat: { id: "old", title: "Unsent" } }]));
  await expect(time.run(relayRequest("GET", "/expired"))).rejects.toMatchObject({
    status: 401,
  });
  await expectEmpty(core);
  expect(create.mock.results[0]!.value.shutdown).toHaveBeenCalledOnce();
  broadcast.mockClear();
  await time.run(signInWithSession("b"));
  expect(await core.invoke("otter:getState")).toMatchObject({
    user: user("b"),
    realtime: "connecting",
  });
  await expectEmpty(core);
  expect(create).toHaveBeenCalledOnce();
  expect(JSON.stringify(broadcast.mock.calls)).not.toContain("Private agent");
  expect(queued()).toEqual([]);
  expect(secrets.has("agent:first:key")).toBe(false);
  expect(exchanges).toHaveLength(1);
  await time.run(syncAccountData());
  expect(exchanges.at(-1)).toMatchObject({ mutations: [], since: 0 });
  expect(exchanges.at(-1)!.client).not.toBe(exchanges[0]!.client);
});

it.each(["expired", "signed out"])(
  "stays %s across a restart if the keychain is locked",
  async (end) => {
    const { host, core, open, queued, secrets } = await fixture();
    const id = accountDataId();
    const pending = queued();
    const remove = host.secrets.delete;
    host.secrets.delete = async (name) => {
      if (name === SESSION_SECRET) throw new Error("locked");
      await remove(name);
    };
    if (end === "expired") {
      await expect(time.run(relayRequest("GET", "/expired"))).rejects.toMatchObject({
        status: 401,
      });
    } else {
      await core.invoke("otter:signOut");
    }
    expect(getOtterUser()).toBeNull();
    expect(secrets.get(SESSION_SECRET)).toBe(session("a"));
    await core.shutdown();
    const offline = await open();
    expect(getOtterUser()).toBeNull();
    await expectEmpty(offline);
    await offline.shutdown();
    host.secrets.delete = remove;
    const recovered = await open();
    expect(getOtterUser()).toBeNull();
    expect(secrets.has(SESSION_SECRET)).toBe(false);
    await time.run(signInWithSession("a"));
    if (end === "expired") {
      expect(accountDataId()).toBe(id);
      expect(queued()).toEqual(pending);
      expect(await recovered.invoke("chats:get", { id: "old" })).toMatchObject({
        title: "Private",
      });
    } else {
      expect(accountDataId()).not.toBe(id);
      expect(queued()).toEqual([]);
      await expectEmpty(recovered);
    }
    await recovered.shutdown();
    await open();
    expect(getOtterUser()).toEqual(user("a"));
  },
);

it("keeps local edits, secrets and exchange identity when the same account reconnects", async () => {
  const { core, create, secrets, exchanges, queued } = await fixture();
  secrets.set("agent:first:pairing", "device-only");
  await time.run(syncAccountData());
  const device = time.sync(deviceId);
  await time.run(mutate([{ op: "chat.set", chat: { id: "old", title: "Unsent" } }]));
  const pending = queued();
  await expect(time.run(relayRequest("GET", "/expired"))).rejects.toMatchObject({
    status: 401,
  });
  await expectEmpty(core);
  await time.run(signInWithSession("a"));
  expect(await core.invoke("chats:get", { id: "old" })).toMatchObject({ title: "Unsent" });
  expect(await core.invoke("agent:providers")).toMatchObject({ selected: "first" });
  expect(queued()).toEqual(expect.arrayContaining(pending));
  expect(secrets.get("agent:first:key")).toBe("private");
  expect(await time.run(create.mock.calls.at(-1)![0].secrets.get("pairing"))).toBe("device-only");
  expect(time.sync(deviceId)).toBe(device);
  await time.run(syncAccountData());
  expect(exchanges.at(-1)).toMatchObject({ client: exchanges[0]!.client, since: 1 });
  expect(JSON.stringify(exchanges)).not.toContain("device-only");
});

it.each(["bearer", "cookie"] as const)(
  "checks the saved owner on %s startup even if the previous account never exchanged",
  async (mode) => {
    const { core, open, host, secrets, create, queued } = await fixture();
    const device = time.sync(deviceId);
    await core.shutdown();
    host.relaySession = mode;
    if (mode === "cookie") host.kind = "web";
    else secrets.set(SESSION_SECRET, session("b"));
    const reopened = await open();
    expect(getOtterUser()).toEqual(user(mode === "cookie" ? "web" : "b"));
    await expectEmpty(reopened);
    expect(create).toHaveBeenCalledOnce();
    expect(queued()).toEqual([]);
    expect(time.sync(deviceId)).toBe(device);
  },
);

it("keeps installed pairings private when a different account reuses an agent id", async () => {
  const { core, open, host, secrets, create } = await fixture();
  await core.shutdown();
  secrets.set("agent:first:pairing", "previous-device");
  secrets.set(SESSION_SECRET, session("b"));
  const reopened = await open();
  await time.run(mutate([{ op: "agent.set", id: "first", name: "New", kind: "fixture" }]));
  await reopened.invoke("agent:providers");
  const context = create.mock.calls.at(-1)![0];
  expect(await time.run(context.secrets.get("pairing"))).toBe("");
  vi.spyOn(host.secrets, "set").mockRejectedValueOnce(new Error("locked"));
  await expect(time.run(context.secrets.set("pairing", "new-device"))).rejects.toThrow("locked");
  expect(await time.run(context.secrets.get("pairing"))).toBe("");
  await time.run(context.secrets.set("pairing", "new-device"));
  expect(await time.run(context.secrets.get("pairing"))).toBe("new-device");
});

it("isolates throwing account observers and never notifies them in a replacement backend", async () => {
  const { core, open, secrets } = await fixture();
  const broken = vi.fn(() => {
    throw new Error("observer failed");
  });
  const healthy = vi.fn();
  const offs = [onOtterAccountChange(broken), onOtterAccountChange(healthy)];
  cleanups.push(...offs);
  await core.invoke("otter:signOut");
  expect(secrets.size).toBe(0);
  expect(healthy).toHaveBeenCalledOnce();
  await core.shutdown();
  await open();
  await time.run(signInWithSession("b"));
  expect(healthy).toHaveBeenCalledOnce();
  expect(broken).toHaveBeenCalledOnce();
});

it("still shuts down every provider and discards the account when one shutdown throws", async () => {
  const { core, host, create, secrets, queued } = await fixture();
  await core.invoke("agent:add", { kind: "fixture" });
  const [broken, healthy] = create.mock.results.map((r) => r.value.shutdown);
  const error = new Error("shutdown failed");
  broken.mockImplementationOnce(() => {
    throw error;
  });
  expect(queued().length).toBeGreaterThan(0);
  expect(await core.invoke("otter:signOut")).toMatchObject({ user: null, realtime: "off" });
  expect(getOtterUser()).toBeNull();
  expect(broken).toHaveBeenCalledOnce();
  expect(healthy).toHaveBeenCalledOnce();
  expect(host.log).toHaveBeenCalledWith("error", "agent", expect.any(String), error);
  expect(queued()).toEqual([]);
  expect(secrets.size).toBe(0);
  await expectEmpty(core);
  await core.shutdown();
  expect(healthy).toHaveBeenCalledOnce();
});

it("clears the outbox on explicit sign-out even if the relay expires that session first", async () => {
  const sent = gate();
  const finish = gate();
  const { core, secrets, queued } = await fixture(() => {
    sent.resolve();
    return finish.promise;
  });
  const signingOut = core.invoke("otter:signOut");
  await sent.promise;
  await expect(time.run(relayRequest("GET", "/expired"))).rejects.toMatchObject({
    status: 401,
  });
  finish.resolve();
  await signingOut;
  expect(queued()).toEqual([]);
  expect(secrets.size).toBe(0);
});

it("doesn't let a delayed sign-out clear a newer session and its edits", async () => {
  const sent = gate();
  const finish = gate();
  const { core, queued } = await fixture(() => {
    sent.resolve();
    return finish.promise;
  });
  const signingOut = core.invoke("otter:signOut");
  await sent.promise;
  await time.run(signInWithSession("b"));
  await core.invoke("agent:add", { kind: "fixture" });
  const pending = queued();
  finish.resolve();
  await signingOut;
  expect(getOtterUser()).toEqual(user("b"));
  expect(queued()).toEqual(pending);
});

it("detaches a stopped provider's callbacks even if the new account uses the same agent id", async () => {
  const { core, create, broadcast, secrets, queued } = await fixture();
  const context = create.mock.calls[0]![0];
  const provider: ChatProvider = create.mock.results[0]!.value;
  const watch = vi.fn<NonNullable<ChatProvider["watch"]>>();
  provider.watch = watch;
  await core.invoke("agent:watch", { provider: "first", sessions: [] });
  const [, , started, read] = watch.mock.calls[0]!;
  await time.run(signInWithSession("b"));
  await time.run(
    mutate([
      { op: "agent.set", id: "first", name: "New agent", kind: "fixture" },
      { op: "secret.set", agent: "first", name: "key", value: "new" },
    ]),
  );
  const pending = queued();
  broadcast.mockClear();
  started({ sessionId: "previous", requestId: "previous" });
  read?.("previous", "1");
  context.recheck();
  expect(await time.run(context.secrets.get("key"))).toBe("");
  await time.run(context.secrets.set("key", "old"));
  await time.run(context.secrets.delete("key"));
  expect(secrets.get("agent:first:key")).toBe("new");
  expect(queued()).toEqual(pending);
  expect(broadcast).not.toHaveBeenCalled();
});

it("drops a previous account's scheduled tasks and doesn't start its queued providers", async () => {
  const { core, create } = await fixture();
  for (let i = 0; i < 4; i++) await core.invoke("agent:add", { kind: "fixture" });
  const listing = gate();
  const finish = gate();
  let started = 0;
  for (const { value } of create.mock.results) {
    const schedules: NonNullable<ChatProvider["schedules"]> = value.schedules;
    const list = schedules.list;
    schedules.list = (settings) =>
      Effect.gen(function* () {
        if (++started === 4) listing.resolve();
        yield* Effect.promise(() => finish.promise);
        return yield* list(settings);
      });
  }
  const pending = core.invoke("agent:scheduled");
  await listing.promise;
  await time.run(signInWithSession("b"));
  finish.resolve();
  const tasks = await pending;
  expect(create).toHaveBeenCalledTimes(5);
  expect(tasks).toEqual([]);
});

it.each(["key", "pairing"])(
  "finishes an agent's pending %s write before switching accounts",
  async (name) => {
    const { host, create, secrets, core, queued } = await fixture();
    const writing = gate();
    const finish = gate();
    const detached = gate();
    const stop = onOtterAccountChange(() => {
      if (!getOtterUser()) detached.resolve();
    });
    cleanups.push(stop);
    const set = host.secrets.set;
    const key = `agent:first:${name}`;
    host.secrets.set = async (keychain, value) => {
      if (keychain === key) {
        writing.resolve();
        await finish.promise;
      }
      await set(keychain, value);
    };
    const pending = time.run(create.mock.calls[0]![0].secrets.set(name, "pending"));
    await writing.promise;
    if (name === "pairing") expect(JSON.stringify(queued())).not.toContain("pending");
    const switching = time.run(signInWithSession("b"));
    await detached.promise;
    await expectEmpty(core);
    finish.resolve();
    await time.adjust(1);
    await Promise.all([pending, switching]);
    expect(getOtterUser()).toEqual(user("b"));
    expect(secrets.has(key)).toBe(false);
    expect(queued()).toEqual([]);
  },
);

it("abandons a legacy import whose keychain read finishes under another account", async () => {
  const { host, core, open, queued } = await fixture();
  const reading = gate();
  const finish = gate();
  host.files.read = async (name) => (name === "agents.json" ? legacy : null);
  host.files.remove = vi.fn(async () => {});
  const get = host.secrets.get;
  host.secrets.get = async (name) => {
    if (name !== "agent:legacy:key") return get(name);
    reading.resolve();
    await finish.promise;
    return "legacy-key";
  };
  const importing = time.run(importLocalAgentData());
  await reading.promise;
  await core.invoke("otter:signOut");
  await time.run(signInWithSession("b"));
  finish.resolve();
  await importing;
  await expectEmpty(core);
  expect(queued()).toEqual([]);
  await core.shutdown();
  const reopened = await open();
  await time.adjust(200);
  await expectEmpty(reopened);
  expect(host.files.remove).not.toHaveBeenCalled();
  await time.run(signInWithSession("a"));
  await time.adjust(0);
  expect(await reopened.invoke("agent:providers")).toMatchObject({ providers: [{ id: "legacy" }] });
  expect(host.files.remove).toHaveBeenCalledWith("agents.json");
});

it("doesn't start a delayed legacy import for a signed-out account", async () => {
  const { host, core, queued } = await fixture();
  host.files.read = async (name) => (name === "agents.json" ? legacy : null);
  host.files.remove = vi.fn(async () => {});
  await core.invoke("otter:signOut");
  await time.adjust(200);
  expect(queued()).toEqual([]);
  expect(host.files.remove).not.toHaveBeenCalled();
});

it("discards a delayed file read after reopening the backend on the same host", async () => {
  const { core, host, open, queued } = await fixture();
  const finish = gate();
  host.files.read = async (name) => {
    if (name !== "agents.json") return null;
    await finish.promise;
    return legacy;
  };
  host.files.remove = vi.fn(async () => {});
  const importing = time.run(importLocalAgentData());
  await core.shutdown();
  const reopened = await open();
  const pending = queued();
  finish.resolve();
  await importing;
  expect(queued()).toEqual(pending);
  expect(host.files.remove).not.toHaveBeenCalled();
  expect(await reopened.invoke("agent:providers")).toMatchObject({ providers: [{ id: "first" }] });
});

it("keeps the previous login and unsent edits when saving the next session fails", async () => {
  const { host, queued, core, secrets } = await fixture();
  const first = accountDataId();
  const changes = queued();
  const write = host.secrets.set;
  host.secrets.set = async (name, value) => {
    if (name === SESSION_SECRET) throw new Error("locked");
    await write(name, value);
  };
  await expect(time.run(signInWithSession("b"))).rejects.toThrow("locked");
  expect(getOtterUser()).toEqual(user("a"));
  expect(accountDataId()).toBe(first);
  expect(queued()).toEqual(changes);
  expect(secrets.get(SESSION_SECRET)).toBe(session("a"));
  expect(await core.invoke("chats:get", { id: "old" })).toMatchObject({ title: "Private" });
});

it("cancels a sign-in while its session is being stored without discarding local work", async () => {
  const { host, queued, secrets } = await fixture();
  const first = accountDataId();
  const changes = queued();
  const writing = gate();
  const finish = gate();
  const write = host.secrets.set;
  host.secrets.set = async (name, value) => {
    if (name === SESSION_SECRET) {
      writing.resolve();
      await finish.promise;
    }
    await write(name, value);
  };
  const pending = time.run(signInWithSession("b"));
  await writing.promise;
  cancelSignIn();
  finish.resolve();
  await expect(pending).rejects.toThrow(/cancelled/);
  expect(getOtterUser()).toEqual(user("a"));
  expect(accountDataId()).toBe(first);
  expect(queued()).toEqual(changes);
  expect(secrets.get(SESSION_SECRET)).toBe(session("a"));
});

it("ties the renderer owner to a copy, keeping it only for recovery on expiry", async () => {
  const { core, broadcast } = await fixture();
  const first = accountDataId();
  expect(first).toBeTruthy();
  await expect(core.invoke("otter:getState")).resolves.toMatchObject({ accountDataId: first });
  await expect(time.run(relayRequest("GET", "/expired"))).rejects.toMatchObject({
    status: 401,
  });
  expect(accountDataId()).toBe(first);
  await time.run(signInWithSession("a"));
  expect(accountDataId()).toBe(first);
  await expect(time.run(relayRequest("GET", "/expired"))).rejects.toMatchObject({
    status: 401,
  });
  broadcast.mockClear();
  await core.invoke("otter:signOut");
  expect(accountDataId()).toBeUndefined();
  expect(broadcast).toHaveBeenCalledWith(
    "otter:state",
    expect.objectContaining({ user: null, accountDataId: undefined }),
  );
  await time.run(signInWithSession("a"));
  expect(accountDataId()).not.toBe(first);
});

it("discards an older Google flow before it can exchange the wrong token", async () => {
  const { core, host, queued } = await fixture();
  const google = gate();
  host.google.signInForIdToken = () =>
    Effect.as(
      Effect.promise(() => google.promise),
      "stale-google-token",
    );
  const old = core.invoke("otter:signIn");
  await time.run(signInWithSession("b"));
  await core.invoke("agent:add", { kind: "fixture" });
  const pending = queued();
  const finish = vi.fn(async () =>
    Response.json(
      {
        user: user("a"),
      },
      { headers: { "set-auth-token": "stale-relay-token" } },
    ),
  );
  mockHttp(finish);
  google.resolve();
  await expect(old).resolves.toBeNull();
  expect(finish).not.toHaveBeenCalled();
  expect(getOtterUser()?.id).toBe("b");
  expect(queued()).toEqual(pending);
});

it("finishes a local sign-out and keychain cleanup before shutdown releases the host", async () => {
  const { core, open, host, secrets, queued } = await fixture();
  const deleting = gate(),
    release = gate();
  const remove = host.secrets.delete;
  host.secrets.delete = async (key) => {
    if (key === "agent:first:key") {
      deleting.resolve();
      await release.promise;
    }
    await remove(key);
  };
  const out = expect(core.invoke("otter:signOut")).rejects.toMatchObject({
    _tag: "BackendStopped",
  });
  await deleting.promise;
  const closed = vi.fn();
  const stopping = core.shutdown().then(closed);
  await time.adjust(1);
  const completedEarly = closed.mock.calls.length;
  release.resolve();
  await Promise.all([stopping, out]);
  expect(completedEarly).toBe(0);
  expect(secrets.has(SESSION_SECRET)).toBe(false);
  expect(queued()).toEqual([]);
  const next = await open();
  expect(getOtterUser()).toBeNull();
  await expectEmpty(next);
});

it("waits for accepted device key writes and records their success across restart", async () => {
  const { core, open, host } = await fixture();
  const started = gate(),
    release = gate();
  const save = host.secrets.set;
  host.secrets.set = async (name, value) => {
    started.resolve();
    await release.promise;
    await save(name, value);
  };
  const key = "secret/first/pairing";
  const pending = time.run(
    commitSecrets(new Map([[key, "saved-pairing"]]), Effect.succeed(true), () => Effect.undefined),
  );
  await started.promise;
  const closed = vi.fn();
  const stopping = core.shutdown().then(closed);
  await time.adjust(1);
  const completedEarly = closed.mock.calls.length;
  release.resolve();
  await Promise.all([pending, stopping]);
  expect(completedEarly).toBe(0);
  await open();
  await expect(time.run(readAgentSecret(key, Effect.succeed(true)))).resolves.toBe("saved-pairing");
});

it("never delivers a previous session's channel token after an account switch", async () => {
  await fixture();
  const response = gate();
  const fetcher = mockTransport();
  mockHttp(async (input: string | Request, init?: RequestInit) => {
    if (!String(input).endsWith("/v1/agent-channels")) return fetcher(input, init);
    await response.promise;
    return Response.json({ token: "only-for-a", channel: { id: "old" } });
  });
  const result = time.run(makeAgentChannel("local"));
  await time.run(signInWithSession("b"));
  response.resolve();
  await expect(result).rejects.toThrow("The Otter account changed.");
});

it("removing an agent also removes its device-only pairing", async () => {
  const { secrets, queued } = await fixture();
  const key = "secret/first/pairing";
  await time.run(
    commitSecrets(new Map([[key, "device-only"]]), Effect.succeed(true), () => Effect.undefined),
  );
  expect(secrets.get("agent:first:pairing")).toBe("device-only");
  await time.run(mutate([{ op: "agent.remove", id: "first" }]));
  expect(secrets.has("agent:first:pairing")).toBe(false);
  expect(await time.run(readAgentSecret(key, Effect.succeed(true)))).toBe("");
  expect(JSON.stringify(queued())).not.toContain("device-only");
});

it("a late keychain read cannot return the key from before a credential rotation", async () => {
  const { host } = await fixture();
  const key = "secret/first/pairing";
  await time.run(
    commitSecrets(new Map([[key, "old"]]), Effect.succeed(true), () => Effect.undefined),
  );
  const started = gate();
  const finish = gate();
  const read = host.secrets.get;
  host.secrets.get = async (name) => {
    const value = await read(name);
    if (name === "agent:first:pairing") {
      started.resolve();
      await finish.promise;
    }
    return value;
  };
  const old = time.run(readAgentSecret(key, Effect.succeed(true)));
  await started.promise;
  await time.run(
    commitSecrets(new Map([[key, "new"]]), Effect.succeed(true), () => Effect.undefined),
  );
  finish.resolve();
  expect(await old).toBe("");
  expect(await time.run(readAgentSecret(key, Effect.succeed(true)))).toBe("new");
});

it("stops a disabled provider immediately and keeps its settings for a fresh activation", async () => {
  const { core, create } = await fixture();
  const first = create.mock.results[0]!.value;
  followUiPreferences({ "otter:modules": JSON.stringify({ agents: false }) });
  expect(first.shutdown).not.toHaveBeenCalled();
  followUiPreferences({ "otter:modules": JSON.stringify({ "extension:fixture": false }) });
  expect(first.shutdown).toHaveBeenCalledOnce();
  expect(await core.invoke("agent:providers")).toMatchObject({
    providers: [],
    selected: null,
    others: [{ id: "first" }],
  });
  const calls = create.mock.calls.length;
  expect(await core.invoke("connections:list")).toEqual([]);
  expect(create).toHaveBeenCalledTimes(calls);
  followUiPreferences({});
  expect(await core.invoke("agent:providers")).toMatchObject({ selected: "first" });
  expect(create).toHaveBeenCalledTimes(calls + 1);
  expect(create.mock.results.at(-1)?.value).not.toBe(first);
  expect(await core.invoke("chats:get", { id: "old" })).toMatchObject({ title: "Private" });
});
