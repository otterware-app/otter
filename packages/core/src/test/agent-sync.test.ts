import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import { DatabaseSync } from "node:sqlite";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import { answering, gate } from "@otter/runtime/testing";
import { onTestFinished, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  AGENT_SYNC_BATCH,
  applyMutation,
  type AgentStore,
  type AgentSyncRequest,
  type AgentSyncResponse,
} from "@otter/contracts/agent-sync";
import type { Chat, ChatTurn } from "@otter/contracts/chats";

/** The relay, as apps/otter-server keeps it: an entry per key, numbered by the write that last changed it. */
const relay = {
  entries: new Map<string, { version: number; value: unknown }>(),
  head: 0,
  requests: [] as AgentSyncRequest[],
  clients: new Map<string, number>(),
  down: false,
  /** The next request is applied, and its answer lost on the way back. */
  loseAnswer: false,
  /** A request carrying this text is refused, as the relay refuses a change it can't take. */
  refuses: null as string | null,
  hold: null as (() => Promise<void>) | null,
  page: 3,
};

const relayStore: AgentStore = {
  get: (key) => Effect.sync(() => structuredClone(relay.entries.get(key)?.value)),
  set: (key, value) =>
    Effect.sync(
      () => void relay.entries.set(key, { version: ++relay.head, value: structuredClone(value) }),
    ),
  turns: (chat) =>
    Effect.sync(() =>
      [...relay.entries]
        .filter(([k]) => k.startsWith(`turn/${chat}/`))
        .map(([, entry]) => structuredClone(entry.value)),
    ),
  removeTurns: (chat) =>
    Effect.sync(() => {
      for (const key of relay.entries.keys())
        if (key.startsWith(`turn/${chat}/`)) relay.entries.delete(key);
    }),
  deviceKeys: (agent) =>
    Effect.sync(() =>
      [...relay.entries.keys()].filter((k) => k.startsWith(`agent-device/${agent}/`)),
    ),
  secretKeys: (agent) =>
    Effect.sync(() => [...relay.entries.keys()].filter((k) => k.startsWith(`secret/${agent}/`))),
};

function exchange({ client, since, mutations }: AgentSyncRequest): AgentSyncResponse {
  const last = relay.clients.get(client) ?? 0;
  for (const { id, mutation } of mutations)
    if (id > last) Effect.runSync(applyMutation(relayStore, mutation));
  relay.clients.set(client, Math.max(last, ...mutations.map((m) => m.id)));
  const newer = [...relay.entries.entries()]
    .filter(([, e]) => e.version > since)
    .sort(([, a], [, b]) => a.version - b.version);
  const page = newer.slice(0, relay.page);
  const more = page.length < newer.length;
  return {
    version: more ? page.at(-1)![1].version : relay.head,
    lastMutationId: relay.clients.get(client)!,
    changes: structuredClone(page.map(([key, { value }]) => ({ key, value }))),
    more,
  };
}

class RelayError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const account = { user: { id: "u1", email: "me@example.com" } as { id: string } | null };

vi.mock("@otter/runtime/identity/otter-account", () => ({
  RelayError,
  OTTER_SIGNED_OUT_MESSAGE: "Signed out",
  getOtterUser: () => account.user,
  onOtterAccountChange: () => {},
  relayRequest: answering(async (_method: string, _route: string, body: AgentSyncRequest) => {
    relay.requests.push(structuredClone(body));
    await relay.hold?.();
    if (relay.down) throw new RelayError(0, "offline");
    if (relay.refuses && JSON.stringify(body.mutations).includes(relay.refuses))
      throw new RelayError(400, "Invalid mutation");
    const answer = exchange(structuredClone(body));
    if (relay.loseAnswer) {
      relay.loseAnswer = false;
      throw new RelayError(0, "connection reset");
    }
    return answer;
  }),
}));

const hermes = {
  kind: "hermes",
  displayName: "Hermes",
  defaults: { enabled: true },
  restartFields: ["baseUrl"],
  fields: {},
  secrets: ["key"],
  create: () => ({ shutdown: () => {}, checkStatus: () => Effect.succeed({}) }),
};
const openclaw = {
  ...hermes,
  kind: "openclaw",
  restartFields: ["url"],
  secrets: ["token", "device-key"],
  deviceSecrets: ["device-key"],
};
const claude = { ...hermes, kind: "claude", secrets: [], deviceFields: ["binaryPath"] };
vi.mock("@otter/runtime/extensions", () => ({
  registeredAgents: () =>
    new Map<string, unknown>([
      ["hermes", hermes],
      ["openclaw", openclaw],
      ["claude", claude],
    ]),
}));

/** A device of the account: its own database, secrets and files, and its own copy of core. */
async function device(files = new Map<string, string>(), database = new DatabaseSync(":memory:")) {
  vi.resetModules();
  const { setPlatform } = await import("@otter/runtime/platform");
  const secrets = new Map<string, string>();
  const broadcasts: [string, unknown][] = [];
  setPlatform({
    broadcast: (channel: string, params: unknown) => broadcasts.push([channel, params]),
    log: () => {},
    deviceName: "Robin's Mac",
    database: () => database,
    files: {
      read: async (name: string) =>
        files.has(name) ? new TextEncoder().encode(files.get(name)) : null,
      write: async (name: string, data: Uint8Array | string) => void files.set(name, String(data)),
      remove: async (name: string) => void files.delete(name),
    },
    secrets: {
      get: async (name: string) => secrets.get(name) ?? null,
      set: async (name: string, value: string) => void secrets.set(name, value),
      delete: async (name: string) => void secrets.delete(name),
    },
  } as never);
  const chats = await import("@otter/extension-agents/core/chats");
  const sync = await import("@otter/runtime/identity/account-sync");
  await Effect.runPromise(sync.selectAccountData(account.user?.id ?? null));
  onTestFinished(() => database.close());
  const scope = Scope.makeUnsafe();
  await Effect.runPromise(Scope.provide(chats.followChats, scope));
  onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  return {
    database,
    files,
    secrets,
    broadcasts,
    sync,
    owner: sync.accountDataId()!,
    chats,
    settings: await import("@otter/extension-agents/core/settings"),
    local: await import("@otter/extension-agents/core/local-import"),
  };
}

type Device = Awaited<ReturnType<typeof device>>;

const chat = (id: string, patch: Partial<Chat> = {}): Chat => ({
  id,
  title: "Plan the offsite",
  provider: "hermes-1",
  sessionId: null,
  sessionOwned: false,
  lastResponseId: null,
  device: null,
  createdAt: 1,
  updatedAt: 10,
  tabs: [],
  turns: [{ id: "u-1", role: "user", text: "Find a venue" }],
  ...patch,
});

function save(
  on: Device,
  c: Chat,
  turns: ChatTurn[] = c.turns,
  settled = true,
  removed: string[] = [],
) {
  const { turns: all, ...row } = c;
  return Effect.runPromise(
    on.chats.saveChat(
      { chat: row, turnIds: all.map((t) => t.id), turns, removed, settled },
      on.owner,
    ),
  );
}

/** Every device as the relay has it: its copy, read the way the app reads it. */
async function view(on: Device) {
  const { chats } = await Effect.runPromise(on.chats.listChats());
  return {
    chats: await Promise.all(chats.map((c) => Effect.runPromise(on.chats.getChat(c.id)))),
    agents: Effect.runSync(on.settings.getProviderSettings),
  };
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  relay.entries.clear();
  relay.clients.clear();
  relay.head = 0;
  relay.page = 3;
  relay.requests.length = 0;
  relay.down = false;
  relay.loseAnswer = false;
  relay.refuses = null;
  relay.hold = null;
  account.user = { id: "u1" };
});

describe("agent sync", () => {
  it("replays an unacknowledged chat once without undoing newer work or reviving deleted turns", async () => {
    const mac = await device();
    const { chatsApi } = await import("@otter/extension-agents/core/chat-operations");
    const original = chat("interrupted");
    const partial: ChatTurn = { id: "a-1", role: "assistant", text: "On it" };
    const { turns, ...row } = original;
    const recovering = {
      chat: row,
      turnIds: ["u-1", "a-1"],
      turns: [...turns, partial],
      removed: [],
      settled: false,
      owner: mac.owner,
      recovering: true as const,
    };
    const replay = () => Effect.runPromise(chatsApi.save(recovering));
    const queued = () =>
      mac.database.prepare("SELECT mutation FROM agent_outbox ORDER BY id").all();
    await replay();
    await Effect.runPromise(mac.sync.syncAccountData());
    expect(queued()).toHaveLength(0);
    await replay();
    expect(queued()).toHaveLength(0);

    const streamed: ChatTurn = { ...partial, items: [{ kind: "text", text: "More progress" }] };
    await save(mac, { ...original, turns: [...turns, streamed] }, [streamed]);
    await Effect.runPromise(mac.sync.syncAccountData());
    await Effect.runPromise(
      chatsApi.save({
        ...recovering,
        turns: [{ ...partial, items: [{ kind: "text", text: "More" }] }],
      }),
    );
    expect((await Effect.runPromise(mac.chats.getChat(row.id)))?.turns).toEqual([
      ...turns,
      streamed,
    ]);
    expect(queued()).toHaveLength(0);

    const complete: ChatTurn = { ...partial, text: "Done", finishedAt: 12 };
    await save(mac, { ...original, turns: [...turns, complete] }, [complete]);
    await Effect.runPromise(mac.sync.syncAccountData());
    await replay();
    expect((await Effect.runPromise(mac.chats.getChat(row.id)))?.turns).toEqual([
      ...turns,
      complete,
    ]);
    expect(queued()).toHaveLength(0);

    const later = { ...original, title: "Newer", updatedAt: 30 };
    await save(mac, later, [], true, ["a-1"]);
    await Effect.runPromise(mac.sync.syncAccountData());
    await replay();
    expect(await Effect.runPromise(mac.chats.getChat(row.id))).toMatchObject(later);
    expect(queued()).toHaveLength(0);

    const missing: ChatTurn = { id: "u-2", role: "user", text: "Unacknowledged" };
    await Effect.runPromise(
      chatsApi.save({
        ...recovering,
        turnIds: ["a-1", "u-2"],
        removed: ["u-1"],
        turns: [partial, missing],
      }),
    );
    expect(await Effect.runPromise(mac.chats.getChat(row.id))).toMatchObject({
      ...later,
      turns: [...turns, missing],
    });
    await Effect.runPromise(mac.chats.deleteChat(row.id, mac.owner));
    await Effect.runPromise(mac.sync.syncAccountData());
    await replay();
    expect(await Effect.runPromise(mac.chats.getChat(row.id))).toBeNull();
    expect(queued()).toHaveLength(0);
  });

  it("only accepts recovered changes from the retained copy, even for the same login", async () => {
    const mac = await device();
    const { turns, ...row } = chat("retained");
    const delta = { chat: row, turns, turnIds: ["u-1"], removed: [], settled: true };
    account.user = null;
    await Effect.runPromise(mac.sync.selectAccountData(null));
    await expect(Effect.runPromise(mac.chats.saveChat(delta, mac.owner, true))).rejects.toThrow(
      "account changed",
    );
    account.user = { id: "u1" };
    await expect(Effect.runPromise(mac.chats.saveChat(delta, mac.owner, true))).rejects.toThrow(
      "account changed",
    );
    await Effect.runPromise(mac.sync.selectAccountData("u1"));
    expect(mac.sync.accountDataId()).toBe(mac.owner);
    await Effect.runPromise(mac.chats.saveChat(delta, mac.owner, true));
    expect((await Effect.runPromise(mac.chats.getChat(row.id)))?.turns).toEqual(turns);
    await Effect.runPromise(mac.sync.selectAccountData(null, true));
    await Effect.runPromise(mac.sync.selectAccountData("u1"));
    expect(mac.sync.accountDataId()).not.toBe(mac.owner);
    await expect(Effect.runPromise(mac.chats.saveChat(delta, mac.owner, true))).rejects.toThrow(
      "account changed",
    );
    expect(await Effect.runPromise(mac.chats.getChat(row.id))).toBeNull();
    expect(mac.database.prepare("SELECT * FROM agent_outbox").all()).toEqual([]);
  });

  it("rejects delayed chat operations from another copy before SQLite or sync can see them", async () => {
    const mac = await device();
    const { chatsApi } = await import("@otter/extension-agents/core/chat-operations");
    const { turns, ...row } = chat("shared-id", { title: "Only A" });
    const changes = { chat: row, turnIds: ["u-1"], turns, removed: [], settled: true };
    const owner = mac.owner;
    const saveA = chatsApi.save({ ...changes, owner });
    const removeA = chatsApi.delete({ id: row.id, owner });
    const adoptA = chatsApi.adopt({ from: row.id, into: "target", owner });

    account.user = null;
    await Effect.runPromise(mac.sync.selectAccountData(null));
    await expect(Effect.runPromise(saveA)).rejects.toThrow("account changed");
    account.user = { id: "u2" };
    await Effect.runPromise(mac.sync.selectAccountData("u2"));
    const next = mac.sync.accountDataId()!;
    expect(next).not.toBe(owner);
    await Effect.runPromise(
      chatsApi.save({
        ...changes,
        owner: next,
        chat: { ...row, title: "Only B" },
        turns: [{ id: "u-1", role: "user", text: "B message" }],
      }),
    );
    await Effect.runPromise(
      chatsApi.save({
        ...changes,
        owner: next,
        chat: { ...row, id: "target", title: "B target" },
        turns: [],
        turnIds: [],
      }),
    );
    const queued = () =>
      mac.database.prepare("SELECT mutation FROM agent_outbox ORDER BY id").all();
    const before = queued();
    for (const delayed of [saveA, removeA, adoptA]) {
      await expect(Effect.runPromise(delayed)).rejects.toThrow("account changed");
    }
    await expect(Effect.runPromise(chatsApi.save(changes as never))).rejects.toThrow("Reload");
    await expect(Effect.runPromise(chatsApi.delete({ id: row.id } as never))).rejects.toThrow(
      "Reload",
    );
    await expect(
      Effect.runPromise(chatsApi.adopt({ from: row.id, into: "target" } as never)),
    ).rejects.toThrow("Reload");
    expect(queued()).toEqual(before);
    expect(await Effect.runPromise(chatsApi.get({ id: row.id, owner }))).toBeNull();
    expect(await Effect.runPromise(chatsApi.list({ owner }))).toMatchObject({ chats: [] });
    expect(await Effect.runPromise(chatsApi.search({ query: "message", owner }))).toEqual([]);
    expect(await Effect.runPromise(chatsApi.get({ id: row.id }))).toMatchObject({
      title: "Only B",
    });
    expect((await Effect.runPromise(chatsApi.list())).chats).toHaveLength(2);
    expect(await Effect.runPromise(chatsApi.search({ query: "message" }))).toHaveLength(1);
    await Effect.runPromise(mac.sync.syncAccountData());
    const synced = JSON.stringify([...relay.entries]);
    expect(synced).toContain("B message");
    expect(synced).not.toContain("Find a venue");
    expect(synced).not.toContain("Only A");
    expect(synced).not.toContain(next);
  });

  it("lists each chat with when its last message came", async () => {
    const mac = await device();
    await save(
      mac,
      chat("c1", {
        updatedAt: 90,
        turns: [
          { id: "u-1", role: "user", text: "Find a venue", startedAt: 20 },
          { id: "a-1", role: "assistant", text: "Two options", startedAt: 21, finishedAt: 40 },
        ],
      }),
    );
    await save(
      mac,
      chat("c2", {
        turns: [
          { id: "u-1", role: "user", text: "Still going?", startedAt: 50 },
          { id: "a-1", role: "assistant", text: "", startedAt: 51 },
        ],
      }),
    );
    await save(mac, chat("c3"));

    const { chats } = await Effect.runPromise(mac.chats.listChats());
    const listed = Object.fromEntries(chats.map((c) => [c.id, c.lastMessageAt]));
    expect(listed).toEqual({ c1: 40, c2: 51, c3: undefined });
  });

  it("gives another device a chat whole, every turn as it was written", async () => {
    const mac = await device();
    const web = await device();
    const turns: ChatTurn[] = Array.from({ length: 150 }, (_, i) => ({
      id: `t-${i}`,
      role: i % 2 ? "assistant" : "user",
      text: `message ${i}`,
      items: [{ kind: "step", step: { kind: "command", title: "ls" }, output: "x".repeat(6000) }],
    }));
    await save(mac, chat("c1", { turns }));
    await Effect.runPromise(mac.sync.syncAccountData());
    await Effect.runPromise(web.sync.syncAccountData());

    expect(await Effect.runPromise(web.chats.getChat("c1"))).toEqual(
      await Effect.runPromise(mac.chats.getChat("c1")),
    );
    expect((await Effect.runPromise(web.chats.getChat("c1")))?.turns).toHaveLength(150);
    expect(web.broadcasts).toContainEqual(["chats:changed", { ids: ["c1"], owner: web.owner }]);
    expect(await Effect.runPromise(web.chats.searchChats("message 149"))).toMatchObject([
      { id: "c1", turnId: "t-149" },
    ]);
  });

  it("keeps both of two changes made apart, and both devices end the same", async () => {
    const mac = await device();
    const web = await device();
    await save(mac, chat("c1"));
    await Effect.runPromise(mac.sync.syncAccountData());
    await Effect.runPromise(web.sync.syncAccountData());

    relay.down = true;
    await save(mac, chat("c1", { title: "Offsite in May", updatedAt: 20 }));
    await save(
      web,
      chat("c1", {
        pinnedAt: 30,
        updatedAt: 30,
        turns: [...chat("c1").turns, { id: "a-1", role: "assistant", text: "Cedar Hall" }],
      }),
      [{ id: "a-1", role: "assistant", text: "Cedar Hall" }],
    );
    // Each device shows its own change at once, offline.
    expect((await Effect.runPromise(mac.chats.getChat("c1")))?.title).toBe("Offsite in May");
    expect((await Effect.runPromise(web.chats.getChat("c1")))?.pinnedAt).toBe(30);

    relay.down = false;
    await Effect.runPromise(mac.sync.syncAccountData());
    await Effect.runPromise(web.sync.syncAccountData());
    await Effect.runPromise(mac.sync.syncAccountData());
    const both = await view(mac);
    expect(await view(web)).toEqual(both);
    expect(both.chats[0]).toMatchObject({ title: "Offsite in May", pinnedAt: 30 });
    expect(both.chats[0]?.turns.map((t) => t.id)).toEqual(["u-1", "a-1"]);
  });

  it("puts turns two devices add at once in one order on both", async () => {
    const mac = await device();
    const web = await device();
    await save(mac, chat("c1"));
    await Effect.runPromise(mac.sync.syncAccountData());
    await Effect.runPromise(web.sync.syncAccountData());

    const add = (on: Device, id: string) =>
      save(on, chat("c1", { turns: [...chat("c1").turns, { id, role: "user", text: id }] }), [
        { id, role: "user", text: id },
      ]);
    await add(mac, "from-mac");
    await add(web, "from-web");
    await Effect.runPromise(mac.sync.syncAccountData());
    await Effect.runPromise(web.sync.syncAccountData());
    await Effect.runPromise(mac.sync.syncAccountData());

    const order = (await Effect.runPromise(mac.chats.getChat("c1")))?.turns.map((t) => t.id);
    expect(order).toEqual(["u-1", "from-mac", "from-web"]);
    expect((await Effect.runPromise(web.chats.getChat("c1")))?.turns.map((t) => t.id)).toEqual(
      order,
    );
  });

  it("lets a deleted chat go everywhere, even from a device still writing to it", async () => {
    const mac = await device();
    const web = await device();
    await save(mac, chat("c1"));
    await Effect.runPromise(mac.sync.syncAccountData());
    await Effect.runPromise(web.sync.syncAccountData());

    await Effect.runPromise(mac.chats.deleteChat("c1", mac.owner));
    await save(web, chat("c1", { title: "Still going", updatedAt: 99 }));
    await Effect.runPromise(mac.sync.syncAccountData());
    await Effect.runPromise(web.sync.syncAccountData());

    expect((await view(web)).chats).toEqual([]);
    expect((await view(mac)).chats).toEqual([]);
  });

  it("sends a streaming turn's latest as one change, not each step", async () => {
    const mac = await device();
    await save(mac, chat("c1"));
    await Effect.runPromise(mac.sync.syncAccountData());
    const sent = relay.head;
    for (let i = 1; i <= 20; i++) {
      const reply = { id: "a-1", role: "assistant" as const, text: "word ".repeat(i) };
      await save(mac, chat("c1", { turns: [...chat("c1").turns, reply] }), [reply], false);
    }
    expect(mac.database.prepare("SELECT count(*) AS n FROM agent_outbox").get()?.n).toBe(1);
    await vi.advanceTimersByTimeAsync(400);
    expect(relay.head - sent).toBe(1);
    expect(relay.entries.get("turn/c1/a-1")?.value).toMatchObject({
      turn: { text: "word ".repeat(20) },
    });
  });

  it("gives the account's devices its agents, their keys, and each device its own fields", async () => {
    const mac = await device();
    const web = await device();
    await Effect.runPromise(
      mac.settings.saveProviderSettings({
        selected: "h1",
        agents: [
          {
            id: "h1",
            kind: "hermes",
            name: "Brokk",
            settings: { enabled: true, baseUrl: "x" } as never,
          },
          {
            id: "cc",
            kind: "claude",
            name: "Claude",
            settings: { binaryPath: "/opt/claude" } as never,
          },
          { id: "oc", kind: "openclaw", name: "Claw", settings: { url: "wss://claw" } as never },
        ],
      }),
    );
    await Effect.runPromise(mac.settings.agentSecrets("h1").set("key", "sk-brokk"));
    await Effect.runPromise(
      mac.settings.agentSecrets("oc", openclaw.deviceSecrets).set("token", "gateway-token"),
    );
    await Effect.runPromise(
      mac.settings.agentSecrets("oc", openclaw.deviceSecrets).set("device-key", "mac-only"),
    );
    await Effect.runPromise(mac.sync.syncAccountData());
    await Effect.runPromise(web.sync.syncAccountData());

    const { agents, selected } = Effect.runSync(web.settings.getProviderSettings);
    expect(selected).toBe("h1");
    expect(agents.map((a) => [a.id, a.name, a.settings])).toEqual([
      ["h1", "Brokk", { enabled: true, baseUrl: "x" }],
      ["cc", "Claude", {}],
      ["oc", "Claw", { url: "wss://claw" }],
    ]);
    expect(web.secrets.get("agent:h1:key")).toBe("sk-brokk");
    expect(web.secrets.get("agent:oc:token")).toBe("gateway-token");
    expect(web.secrets.has("agent:oc:device-key")).toBe(false);
    expect(JSON.stringify([...relay.entries])).not.toContain("mac-only");

    // Removed on one, gone on both, with its keys.
    const { agents: all } = Effect.runSync(web.settings.getProviderSettings);
    await Effect.runPromise(
      web.settings.saveProviderSettings({
        selected: null,
        agents: all.filter((a) => a.id !== "h1"),
      }),
    );
    await Effect.runPromise(web.sync.syncAccountData());
    await Effect.runPromise(mac.sync.syncAccountData());
    expect(Effect.runSync(mac.settings.getProviderSettings).agents.map((a) => a.id)).toEqual([
      "cc",
      "oc",
    ]);
    expect(mac.secrets.has("agent:h1:key")).toBe(false);
    expect(Effect.runSync(mac.settings.getProviderSettings).agents[0]?.settings).toEqual({
      binaryPath: "/opt/claude",
    });
  });

  it("shows nothing without the account, and starts over for another", async () => {
    const mac = await device();
    await save(mac, chat("c1"));
    await Effect.runPromise(
      mac.settings.saveProviderSettings({
        selected: null,
        agents: [{ id: "h1", kind: "hermes", name: "Brokk", settings: {} as never }],
      }),
    );
    await Effect.runPromise(mac.settings.agentSecrets("h1").set("key", "sk-brokk"));
    await Effect.runPromise(mac.sync.syncAccountData());

    account.user = null;
    expect(await view(mac)).toEqual({ chats: [], agents: { selected: null, agents: [] } });

    account.user = { id: "u1" };
    expect((await view(mac)).chats).toHaveLength(1);

    relay.entries.clear();
    account.user = { id: "u2" };
    expect(await view(mac)).toEqual({ chats: [], agents: { selected: null, agents: [] } });
    expect(await Effect.runPromise(mac.chats.getChat("c1"))).toBeNull();
    expect(await Effect.runPromise(mac.chats.searchChats("venue"))).toEqual([]);
    expect(Effect.runSync(mac.sync.entry("agent/h1", S.Json))).toBeUndefined();
    await Effect.runPromise(mac.sync.syncAccountData());
    expect((await view(mac)).chats).toEqual([]);
    expect(mac.secrets.has("agent:h1:key")).toBe(false);
  });

  it("sends what this device kept before to the account once, keeping the chats' device", async () => {
    const database = new DatabaseSync(":memory:");
    database.exec(`
      CREATE TABLE chats (id TEXT PRIMARY KEY, updatedAt INTEGER NOT NULL, chat TEXT NOT NULL);
      CREATE TABLE chat_turns (chatId TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL,
        role TEXT NOT NULL, text TEXT NOT NULL, turn TEXT NOT NULL, PRIMARY KEY (chatId, id));
      CREATE TABLE chat_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    const { turns, ...row } = chat("old", { device: { id: "dev-1", name: "Mac" } });
    database.prepare("INSERT INTO chats VALUES (?, ?, ?)").run("old", 10, JSON.stringify(row));
    turns.forEach((t, i) =>
      database
        .prepare("INSERT INTO chat_turns VALUES (?, ?, ?, ?, ?, ?)")
        .run("old", t.id, i, t.role, t.text, JSON.stringify(t)),
    );
    database
      .prepare("INSERT INTO chat_state VALUES ('device', ?)")
      .run(JSON.stringify({ id: "dev-1" }));
    const files = new Map([
      [
        "agents.json",
        JSON.stringify({
          selected: "cc",
          agents: [{ id: "cc", kind: "claude", name: "Claude", settings: { binaryPath: "/x" } }],
          removed: ["gone"],
        }),
      ],
    ]);
    const mac = await device(files, database);
    await Effect.runPromise(mac.local.importLocalAgentData());
    await Effect.runPromise(mac.sync.syncAccountData());

    expect(Effect.runSync(mac.sync.deviceId)).toBe("dev-1");
    expect(files.has("agents.json")).toBe(false);
    expect(
      database
        .prepare("SELECT name FROM sqlite_master WHERE name IN ('chats', 'chat_turns')")
        .all(),
    ).toEqual([]);
    const web = await device();
    await Effect.runPromise(web.sync.syncAccountData());
    expect((await Effect.runPromise(web.chats.getChat("old")))?.turns).toEqual(turns);
    expect(Effect.runSync(web.settings.getProviderSettings).selected).toBe("cc");
    expect(relay.entries.get("agent-device/cc/dev-1")?.value).toEqual({ binaryPath: "/x" });
    expect(relay.entries.get("agent/gone")?.value).toBeNull();
    await Effect.runPromise(mac.local.importLocalAgentData());
    expect(relay.entries.get("chat/old")?.version).toBeLessThan(relay.head + 1);
  });

  it("counts multibyte turn text when splitting, coalescing and batching writes", async () => {
    const mac = await device();
    const turns: ChatTurn[] = Array.from({ length: 6 }, (_, index) => ({
      id: String(index),
      role: "assistant",
      text: "海".repeat(300_000),
    }));
    await save(mac, chat("thread", { turns }));
    const rows = mac.database.prepare("SELECT mutation FROM agent_outbox").all();
    await Effect.runPromise(mac.sync.syncAccountData());
    const bytes = (value: string) => new TextEncoder().encode(value).length;
    for (const row of rows) expect(bytes(String(row.mutation))).toBeLessThanOrEqual(1_000_000);
    for (const request of relay.requests)
      expect(bytes(JSON.stringify(request))).toBeLessThanOrEqual(AGENT_SYNC_BATCH.bytes);
    expect(relay.requests.length).toBeGreaterThan(1);
    expect((await Effect.runPromise(mac.chats.getChat("thread")))?.turns.map((t) => t.id)).toEqual(
      turns.map((t) => t.id),
    );
  });

  async function connected() {
    const mac = await device();
    const web = await device();
    await Effect.runPromise(
      mac.sync.mutate([
        { op: "agent.set", id: "h", name: "Home", kind: "hermes", settings: { baseUrl: "old" } },
        { op: "secret.set", agent: "h", name: "key", value: "old-key" },
      ]),
    );
    await Effect.runPromise(mac.sync.syncAccountData());
    await Effect.runPromise(web.sync.syncAccountData());
    relay.requests.length = 0;
    const change = () =>
      Effect.runPromise(
        mac.sync.mutate([
          { op: "secret.set", agent: "h", name: "key", value: "new-key" },
          { op: "agent.set", id: "h", kind: "hermes", settings: { baseUrl: "new" } },
        ]),
      );
    return { mac, web, change };
  }

  it("queues a credential in protected storage and retries each exact version after a lost reply", async () => {
    const { mac, change } = await connected();
    await change();
    const queued = () => [
      ...mac.database.prepare("SELECT mutation FROM agent_outbox").all(),
      ...mac.database.prepare("SELECT value FROM agent_entries").all(),
      ...mac.database.prepare("SELECT value FROM agent_sync_state").all(),
    ];
    expect(JSON.stringify(queued())).not.toContain("new-key");
    relay.loseAnswer = true;
    await Effect.runPromise(mac.sync.syncAccountData());
    await Effect.runPromise(mac.settings.agentSecrets("h").set("key", "third-key"));
    expect(JSON.stringify(queued())).not.toContain("third-key");
    await Effect.runPromise(mac.sync.syncAccountData());
    const sent = relay.requests.map((req) =>
      req.mutations.flatMap(({ mutation }) =>
        mutation.op === "secret.set" ? [mutation.value] : [],
      ),
    );
    expect(sent).toEqual([["new-key"], ["new-key", "third-key"]]);
    expect([...mac.secrets]).toEqual([["agent:h:key", "third-key"]]);
  });

  it("never substitutes a current key when it cannot read the queued credential", async () => {
    const { mac, change } = await connected();
    await change();
    const get = vi.spyOn(mac.secrets, "get").mockImplementationOnce(() => undefined);
    await Effect.runPromise(mac.sync.syncAccountData());
    expect(relay.requests).toEqual([]);
    get.mockRestore();
    await Effect.runPromise(mac.sync.syncAccountData());
    expect(relay.entries.get("secret/h/key")?.value).toBe("new-key");
  });

  it("drops the protected pending credentials on explicit discard", async () => {
    const { mac, change } = await connected();
    await change();
    await Effect.runPromise(mac.sync.clearAccountData(undefined));
    expect([...mac.secrets]).toEqual([]);
    expect(mac.database.prepare("SELECT * FROM agent_outbox").all()).toEqual([]);
  });

  it("revokes a device pairing when another device switches the gateway", async () => {
    const mac = await device();
    const web = await device();
    await Effect.runPromise(
      mac.sync.mutate([
        { op: "agent.set", id: "claw", name: "Home", kind: "openclaw", settings: { url: "one" } },
        { op: "secret.set", agent: "claw", name: "token", value: "shared-one" },
      ]),
    );
    await Effect.runPromise(mac.sync.syncAccountData());
    await Effect.runPromise(web.sync.syncAccountData());
    const keys = web.settings.agentSecrets("claw", openclaw.deviceSecrets);
    await Effect.runPromise(keys.set("device-key", "pair-one"));
    await Effect.runPromise(
      mac.sync.mutate([{ op: "agent.set", id: "claw", kind: "openclaw", name: "Renamed" }]),
    );
    await Effect.runPromise(mac.sync.syncAccountData());
    await Effect.runPromise(web.sync.syncAccountData());
    expect(await Effect.runPromise(keys.get("device-key"))).toBe("pair-one");
    await Effect.runPromise(
      mac.sync.mutate([
        { op: "secret.set", agent: "claw", name: "token", value: "shared-two" },
        { op: "agent.set", id: "claw", kind: "openclaw", settings: { url: "two" } },
      ]),
    );
    await Effect.runPromise(mac.sync.syncAccountData());
    await Effect.runPromise(web.sync.syncAccountData());
    expect(Effect.runSync(web.settings.getAgentEntry("claw"))?.settings).toMatchObject({
      url: "two",
    });
    expect(await Effect.runPromise(keys.get("token"))).toBe("shared-two");
    expect(await Effect.runPromise(keys.get("device-key"))).toBe("");
  });

  it("never leaves a rejected credential available for an old address that had no key", async () => {
    const mac = await device();
    await Effect.runPromise(
      mac.sync.mutate([
        { op: "agent.set", id: "h", name: "Home", kind: "hermes", settings: { baseUrl: "one" } },
      ]),
    );
    await Effect.runPromise(mac.sync.syncAccountData());
    await Effect.runPromise(
      mac.sync.mutate([
        { op: "secret.set", agent: "h", name: "key", value: "rejected" },
        { op: "agent.set", id: "h", kind: "hermes", settings: { baseUrl: "two" } },
      ]),
    );
    relay.refuses = "rejected";
    await Effect.runPromise(mac.sync.syncAccountData());
    expect(Effect.runSync(mac.settings.getAgentEntry("h"))?.settings).toMatchObject({
      baseUrl: "one",
    });
    expect(await Effect.runPromise(mac.settings.agentSecrets("h").get("key"))).toBe("");
  });

  it("replays a newer device's operations and fields unchanged, in order", async () => {
    const mac = await device();
    const changes = [
      { op: "future.action", future: 1 },
      { op: "pref.set", name: "theme", value: "dark", extra: { a: true } },
      { op: "secret.set", agent: "h", name: "key", value: "hidden", revision: 9 },
    ];
    const insert = mac.database.prepare("INSERT INTO agent_outbox (id, mutation) VALUES (?, ?)");
    changes.forEach((value, i) => insert.run(i + 1, JSON.stringify(value)));
    await Effect.runPromise(mac.sync.selectAccountData("u1"));
    await Effect.runPromise(mac.sync.syncAccountData());
    expect(relay.requests[0]?.mutations).toEqual(
      changes.map((mutation, i) => ({ id: i + 1, mutation })),
    );
  });

  it("migrates existing outbox credentials without renumbering a sent id", async () => {
    const mac = await device();
    const change = { op: "secret.set", agent: "h", name: "key", value: "pre-upgrade" };
    mac.database
      .prepare("INSERT INTO agent_outbox (id, mutation) VALUES (?, ?)")
      .run(14, JSON.stringify(change));
    await Effect.runPromise(mac.sync.selectAccountData("u1"));
    expect(
      mac.database.prepare("SELECT mutation FROM agent_outbox WHERE id = 14").get()?.mutation,
    ).not.toContain("pre-upgrade");
    await Effect.runPromise(mac.sync.syncAccountData());
    expect(relay.requests.at(-1)?.mutations).toEqual([{ id: 14, mutation: change }]);
    expect(mac.secrets.size).toBe(0);
  });

  it.each(["Swift", "SQLite"])(
    "keeps an installed %s gateway edit intact at a batch boundary",
    async (source) => {
      const mac = await device();
      const previous = [
        ...Array.from({ length: AGENT_SYNC_BATCH.mutations - 1 }, (_, i) => ({
          op: "pref.set",
          name: "option" + i,
          value: true,
        })),
        { op: "secret.set", agent: "h", name: "key", value: "installed-key" },
        {
          op: "agent.set",
          id: "h",
          kind: "hermes",
          name: "Work",
          settings: { baseUrl: "installed" },
        },
      ].map((mutation, i) => ({ id: i + 14, mutation }));
      if (source === "Swift") {
        mac.sync.openAccountSync(async () =>
          JSON.stringify({ client: "iphone", sent: 14, nextId: 300, outbox: previous }),
        );
      } else {
        const insert = mac.database.prepare(
          "INSERT INTO agent_outbox (id, mutation) VALUES (?, ?)",
        );
        for (const { id, mutation } of previous) insert.run(id, JSON.stringify(mutation));
        await Effect.runPromise(mac.sync.selectAccountData("u1"));
      }
      await Effect.runPromise(mac.sync.syncAccountData());
      expect(relay.requests[0]?.mutations).toEqual(previous.slice(0, -2));
      expect(relay.requests[1]?.mutations).toEqual(previous.slice(-2));
    },
  );

  it.each([1, 2])(
    "resumes a Swift queue interrupted on credential %d before sending newer edits",
    async (failAt) => {
      const phone = await device();
      const { secrets } = (await import("@otter/runtime/platform")).platform();
      const write = secrets.set;
      let count = 0;
      let locked = true;
      secrets.set = async (name, value) => {
        if (locked && ++count >= failAt) throw new Error("locked");
        await write(name, value);
      };
      const previous = [
        { id: 11, mutation: { op: "pref.set", name: "earlier", value: true } },
        { id: 12, mutation: { op: "secret.set", agent: "a", name: "key", value: "first" } },
        { id: 13, mutation: { op: "secret.set", agent: "b", name: "key", value: "second" } },
      ];
      const read = async () =>
        JSON.stringify({ client: "previous", sent: 11, nextId: 18, outbox: previous });
      const stop = phone.sync.openAccountSync(read);
      await Effect.runPromise(phone.sync.syncAccountData());
      await Effect.runPromise(phone.sync.mutate([{ op: "pref.set", name: "later", value: true }]));
      await Effect.runPromise(phone.sync.syncAccountData());
      expect(relay.requests).toEqual([]);
      expect(phone.secrets.size).toBe(0);
      await Effect.runPromise(stop());
      locked = false;
      const finish = phone.sync.openAccountSync(read);
      await Effect.runPromise(phone.sync.syncAccountData());
      expect(relay.requests[0]?.client).toBe("previous");
      expect(relay.requests[0]?.mutations.slice(0, 3)).toEqual(previous);
      expect(relay.requests[0]?.mutations[3]?.id).toBeGreaterThanOrEqual(18);
      expect(relay.entries.get("pref/earlier")?.value).toBe(true);
      expect(relay.entries.get("pref/later")?.value).toBe(true);
      expect(phone.secrets.size).toBe(0);
      await Effect.runPromise(finish());
    },
  );

  it("waits for the keychain before draining an installed SQLite queue", async () => {
    const mac = await device();
    const mutation = { op: "secret.set", agent: "h", name: "key", value: "from-install" };
    mac.database
      .prepare("INSERT INTO agent_outbox (id, mutation) VALUES (?,?)")
      .run(53, JSON.stringify(mutation));
    const { secrets } = (await import("@otter/runtime/platform")).platform();
    const write = secrets.set;
    secrets.set = async () => {
      throw new Error("locked");
    };
    await Effect.runPromise(mac.sync.selectAccountData("u1"));
    await Effect.runPromise(mac.sync.syncAccountData());
    expect(relay.requests).toEqual([]);
    secrets.set = write;
    await Effect.runPromise(mac.sync.syncAccountData());
    expect(relay.requests[0]?.mutations).toEqual([{ id: 53, mutation }]);
    expect(mac.secrets.size).toBe(0);
  });

  it("finds a complete connection at the end of a long installed settings history", async () => {
    const mac = await device();
    const insert = mac.database.prepare("INSERT INTO agent_outbox (mutation) VALUES (?)");
    for (let i = 0; i < AGENT_SYNC_BATCH.mutations - 1; i++)
      insert.run(JSON.stringify({ op: "agent.set", id: "h", kind: "hermes", name: "Name " + i }));
    insert.run(JSON.stringify({ op: "secret.set", agent: "h", name: "key", value: "key" }));
    insert.run(
      JSON.stringify({ op: "agent.set", id: "h", kind: "hermes", settings: { baseUrl: "two" } }),
    );
    await Effect.runPromise(mac.sync.selectAccountData("u1"));
    await Effect.runPromise(mac.sync.syncAccountData());
    expect(relay.requests.length).toBe(2);
    for (const { mutations } of relay.requests) {
      const changed = mutations.some(
        ({ mutation }) => mutation.op === "agent.set" && !!mutation.settings?.baseUrl,
      );
      expect(mutations.some(({ mutation }) => mutation.op === "secret.set")).toBe(changed);
    }
  });

  it("sends a gateway and key in the same relay transaction across batch boundaries", async () => {
    const { mac, change } = await connected();
    await Effect.runPromise(
      mac.sync.mutate(
        Array.from({ length: AGENT_SYNC_BATCH.mutations - 1 }, (_, i) => ({
          op: "pref.set",
          name: "option" + i,
          value: true,
        })),
      ),
    );
    await change();
    await Effect.runPromise(mac.sync.syncAccountData());
    const sent = relay.requests.map(({ mutations }) =>
      mutations.map(({ mutation }) => mutation.op),
    );
    expect(sent[0]).toHaveLength(AGENT_SYNC_BATCH.mutations - 1);
    expect(sent[1]).toEqual(["secret.set", "agent.set"]);
  });

  it("does not deliver half a connection when a different edit in the batch was refused", async () => {
    const { mac, change } = await connected();
    await change();
    await Effect.runPromise(mac.sync.mutate([{ op: "pref.set", name: "option", value: "reject" }]));
    relay.refuses = "reject";
    await Effect.runPromise(mac.sync.syncAccountData());
    for (const { mutations } of relay.requests) {
      const ops = new Set(mutations.map(({ mutation }) => mutation.op));
      expect(ops.has("agent.set")).toEqual(ops.has("secret.set"));
    }
    expect(relay.entries.get("secret/h/key")?.value).toBe("new-key");
    expect(relay.entries.get("pref/option")).toBeUndefined();
  });

  it("drops a refused connection together with its credential", async () => {
    const { mac, change } = await connected();
    await change();
    relay.refuses = '"baseUrl":"new"';
    await Effect.runPromise(mac.sync.syncAccountData());
    expect(relay.entries.get("secret/h/key")?.value).toBe("old-key");
    expect(await Effect.runPromise(mac.settings.agentSecrets("h").get("key"))).toBe("old-key");
    expect(Effect.runSync(mac.settings.getAgentEntry("h"))?.settings).toMatchObject({
      baseUrl: "old",
    });
  });

  it("keeps the previous connection intact across an interrupted page boundary", async () => {
    const { mac, web, change } = await connected();
    const changed = vi.fn();
    web.sync.onAgentsChanged(changed);
    await change();
    await Effect.runPromise(mac.sync.syncAccountData());
    relay.page = 1;
    let calls = 0;
    relay.hold = async () => {
      if (++calls === 2) throw new RelayError(0, "offline");
    };
    await Effect.runPromise(web.sync.syncAccountData());
    expect(await Effect.runPromise(web.settings.agentSecrets("h").get("key"))).toBe("old-key");
    expect(Effect.runSync(web.settings.getAgentEntry("h"))?.settings).toMatchObject({
      baseUrl: "old",
    });
    expect(changed).not.toHaveBeenCalled();
    relay.hold = null;
    await Effect.runPromise(web.sync.syncAccountData());
    expect(changed).toHaveBeenCalledTimes(1);
    expect(await Effect.runPromise(web.settings.agentSecrets("h").get("key"))).toBe("new-key");
    expect(Effect.runSync(web.settings.getAgentEntry("h"))?.settings).toMatchObject({
      baseUrl: "new",
    });
  });

  it("retries an interrupted keychain change without exposing the old key to the new gateway", async () => {
    const { mac, web, change } = await connected();
    await change();
    await Effect.runPromise(mac.sync.syncAccountData());
    vi.spyOn(web.secrets, "set").mockImplementationOnce(() => {
      throw new Error("locked");
    });
    await Effect.runPromise(web.sync.syncAccountData());
    expect(await Effect.runPromise(web.settings.agentSecrets("h").get("key"))).toBe("");
    await Effect.runPromise(web.sync.syncAccountData());
    expect(await Effect.runPromise(web.settings.agentSecrets("h").get("key"))).toBe("new-key");
    expect(Effect.runSync(web.settings.getAgentEntry("h"))?.settings).toMatchObject({
      baseUrl: "new",
    });
  });

  it("sends a long chat in parts the relay takes, and every part arrives", async () => {
    const mac = await device();
    const turns: ChatTurn[] = ["a", "b", "c"].map((id) => ({
      id,
      role: "assistant",
      text: id.repeat(600_000),
    }));
    await save(mac, chat("c1", { turns }));
    const rows = mac.database.prepare("SELECT mutation FROM agent_outbox").all();
    expect(rows.length).toBeGreaterThan(2);
    for (const row of rows) expect(String(row.mutation).length).toBeLessThanOrEqual(1_000_000);
    await Effect.runPromise(mac.sync.syncAccountData());
    expect(["a", "b", "c"].map((id) => relay.entries.has(`turn/c1/${id}`))).toEqual([
      true,
      true,
      true,
    ]);
  });

  it("lets a replacement account sync while an older exchange is still suspended", async () => {
    const mac = await device();
    await Effect.runPromise(mac.sync.mutate([{ op: "pref.set", name: "theme", value: "old" }]));
    const old = gate();
    relay.hold = () => old.promise;
    const stale = Effect.runPromise(mac.sync.syncAccountData());
    await vi.advanceTimersByTimeAsync(1);
    expect(relay.requests).toHaveLength(1);
    relay.hold = null;
    account.user = { id: "u2" };
    await Effect.runPromise(mac.sync.selectAccountData(account.user.id));
    await Effect.runPromise(mac.sync.mutate([{ op: "pref.set", name: "theme", value: "new" }]));
    const fresh = Effect.runPromise(mac.sync.syncAccountData());
    await vi.advanceTimersByTimeAsync(1);
    try {
      expect(relay.entries.get("pref/theme")?.value).toBe("new");
    } finally {
      old.resolve();
      await Promise.all([stale, fresh]);
    }
    expect(Effect.runSync(mac.sync.entry("pref/theme", S.Json))).toBe("new");
  });

  it("ignores an old account's refused batch after a different sign-in", async () => {
    const mac = await device();
    await Effect.runPromise(mac.sync.mutate([{ op: "pref.set", name: "theme", value: "old" }]));
    let release!: () => void;
    let sent!: () => void;
    const requested = new Promise<void>((resolve) => {
      sent = resolve;
    });
    relay.hold = async () => {
      sent();
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    };
    relay.refuses = "old";
    const stale = Effect.runPromise(mac.sync.syncAccountData());
    await requested;
    account.user = null;
    await Effect.runPromise(mac.sync.clearAccountData(undefined));
    account.user = { id: "u2" };
    await Effect.runPromise(mac.sync.mutate([{ op: "pref.set", name: "theme", value: "new" }]));
    relay.hold = null;
    release();
    await stale;
    expect(Effect.runSync(mac.sync.entry("pref/theme", S.Json))).toBe("new");
    await Effect.runPromise(mac.sync.syncAccountData());
    expect(relay.entries.get("pref/theme")?.value).toBe("new");
  });

  it("retains unrelated offline chats while recovering from a refused preference", async () => {
    const mac = await device();
    await save(mac, chat("cached"));
    await Effect.runPromise(mac.sync.syncAccountData());
    await Effect.runPromise(
      mac.sync.mutate([{ op: "pref.set", name: "option", value: "refused" }]),
    );
    relay.refuses = "refused";
    let n = 0;
    relay.hold = async () => {
      if (++n > 1) throw new RelayError(0, "offline");
    };
    await Effect.runPromise(mac.sync.syncAccountData());
    expect((await Effect.runPromise(mac.chats.getChat("cached")))?.title).toBe("Plan the offsite");
    relay.hold = null;
    await Effect.runPromise(mac.sync.syncAccountData());
    expect(Effect.runSync(mac.sync.entry("pref/option", S.Json))).toBeUndefined();
    expect((await Effect.runPromise(mac.chats.getChat("cached")))?.title).toBe("Plan the offsite");
  });

  it("resumes a paged rebuild without dropping confirmed keys or newer work", async () => {
    const mac = await device();
    const stop = mac.sync.openAccountSync();
    await save(mac, chat("kept"));
    await save(mac, chat("edited"));
    await Effect.runPromise(mac.sync.syncAccountData());
    await Effect.runPromise(
      mac.sync.mutate([
        {
          op: "chat.set",
          chat: { id: "refused", title: "Unconfirmed", provider: "h", createdAt: 1 },
        },
      ]),
    );
    relay.refuses = "refused";
    relay.page = 1;
    let n = 0;
    relay.hold = async () => {
      if (++n > 2) throw new RelayError(0, "offline");
    };
    await Effect.runPromise(mac.sync.syncAccountData());
    await Effect.runPromise(stop());
    expect(mac.database.prepare("SELECT key FROM agent_unconfirmed").all()).toHaveLength(4);
    expect((await Effect.runPromise(mac.chats.getChat("kept")))?.turns).toHaveLength(1);
    expect((await Effect.runPromise(mac.chats.getChat("edited")))?.turns).toHaveLength(1);
    const finish = mac.sync.openAccountSync();
    await Effect.runPromise(mac.sync.selectAccountData("u1"));
    await save(mac, chat("edited", { title: "Changed while offline" }));
    relay.hold = null;
    await Effect.runPromise(mac.sync.syncAccountData());
    expect(await Effect.runPromise(mac.chats.getChat("kept"))).toMatchObject({
      title: "Plan the offsite",
    });
    expect(await Effect.runPromise(mac.chats.getChat("edited"))).toMatchObject({
      title: "Changed while offline",
    });
    expect(await Effect.runPromise(mac.chats.getChat("refused"))).toBeNull();
    expect(mac.database.prepare("SELECT key FROM agent_unconfirmed").all()).toEqual([]);
    await Effect.runPromise(finish());
  });

  it("retires the old pairing if a gateway moved during recovery from another refused edit", async () => {
    const mac = await device();
    await Effect.runPromise(
      mac.sync.mutate([
        { op: "agent.set", id: "c", kind: "openclaw", name: "Work", settings: { url: "first" } },
      ]),
    );
    await Effect.runPromise(mac.sync.syncAccountData());
    const keys = mac.settings.agentSecrets("c", openclaw.deviceSecrets);
    await Effect.runPromise(keys.set("device-key", "first-pairing"));
    Effect.runSync(
      relayStore.set("agent/c", {
        id: "c",
        name: "Work",
        kind: "openclaw",
        settings: { url: "second" },
      }),
    );
    await Effect.runPromise(mac.sync.mutate([{ op: "pref.set", name: "bad", value: "refused" }]));
    relay.refuses = "refused";
    await Effect.runPromise(mac.sync.syncAccountData());
    expect(Effect.runSync(mac.settings.getAgentEntry("c"))?.settings).toMatchObject({
      url: "second",
    });
    expect(await Effect.runPromise(keys.get("device-key"))).toBe("");
  });

  it("keeps the newer local pairing when only its predecessor was refused", async () => {
    const mac = await device();
    await Effect.runPromise(
      mac.sync.mutate([
        { op: "agent.set", id: "c", kind: "openclaw", name: "Work", settings: { url: "first" } },
      ]),
    );
    await Effect.runPromise(mac.sync.syncAccountData());
    for (const url of ["refused", "replacement"]) {
      await Effect.runPromise(
        mac.sync.mutate(
          [{ op: "agent.set", id: "c", kind: "openclaw", settings: { url } }],
          undefined,
          { deviceSecrets: new Map([["secret/c/device-key", url + "-pairing"]]) },
        ),
      );
    }
    relay.refuses = "refused";
    await Effect.runPromise(mac.sync.syncAccountData());
    expect(Effect.runSync(mac.settings.getAgentEntry("c"))?.settings).toMatchObject({
      url: "replacement",
    });
    expect(
      await Effect.runPromise(
        mac.settings.agentSecrets("c", openclaw.deviceSecrets).get("device-key"),
      ),
    ).toBe("replacement-pairing");
  });

  it("drops a change the relay refuses, with what it did here, and sends the rest", async () => {
    const mac = await device();
    relay.refuses = "Refused title";
    await save(mac, chat("c1"));
    await save(mac, chat("c2", { title: "Refused title" }));
    await save(mac, chat("c3"));
    await Effect.runPromise(mac.sync.syncAccountData());
    expect([...relay.entries.keys()].filter((k) => k.startsWith("chat/"))).toEqual([
      "chat/c1",
      "chat/c3",
    ]);
    const { chats } = await Effect.runPromise(mac.chats.listChats());
    expect(chats.map((c) => c.id).sort()).toEqual(["c1", "c3"]);
    expect((await Effect.runPromise(mac.chats.getChat("c3")))?.title).toBe("Plan the offsite");
  });

  it("keeps a change made after a send whose answer was lost", async () => {
    const mac = await device();
    const reply = (text: string): ChatTurn => ({ id: "a-1", role: "assistant", text });
    await save(mac, chat("c1", { turns: [reply("first")] }));
    relay.loseAnswer = true;
    await Effect.runPromise(mac.sync.syncAccountData());
    await save(mac, chat("c1", { turns: [reply("second")] }), [reply("second")], false);
    await Effect.runPromise(mac.sync.syncAccountData());
    expect(relay.entries.get("turn/c1/a-1")?.value).toMatchObject({ turn: { text: "second" } });
  });

  it("uploads what a device kept before without writing over what the account has since", async () => {
    const web = await device();
    const done: ChatTurn = {
      id: "a-1",
      role: "assistant",
      text: "",
      items: [{ kind: "step", step: { kind: "command", title: "ls" }, output: "abc…" }],
      finishedAt: 20,
    };
    await save(web, chat("c1", { updatedAt: 20, turns: [...chat("c1").turns, done] }));
    await Effect.runPromise(web.sync.syncAccountData());

    const database = new DatabaseSync(":memory:");
    database.exec(`
      CREATE TABLE chats (id TEXT PRIMARY KEY, updatedAt INTEGER NOT NULL, chat TEXT NOT NULL);
      CREATE TABLE chat_turns (chatId TEXT NOT NULL, id TEXT NOT NULL, position INTEGER NOT NULL,
        role TEXT NOT NULL, text TEXT NOT NULL, turn TEXT NOT NULL, PRIMARY KEY (chatId, id));
    `);
    const older = chat("c1", {
      updatedAt: 10,
      turns: [
        { id: "u-0", role: "user", text: "Earlier, before the relay's last turns" },
        ...chat("c1").turns,
        {
          ...done,
          text: "partial",
          items: [{ kind: "step", step: { kind: "command", title: "ls" }, output: "abcdef" }],
          finishedAt: undefined,
        },
      ],
    });
    const { turns, ...row } = older;
    database.prepare("INSERT INTO chats VALUES (?, ?, ?)").run("c1", 10, JSON.stringify(row));
    turns.forEach((t, i) =>
      database
        .prepare("INSERT INTO chat_turns VALUES (?, ?, ?, ?, ?, ?)")
        .run("c1", t.id, i, t.role, t.text, JSON.stringify(t)),
    );
    const mac = await device(new Map(), database);
    await Effect.runPromise(mac.local.importLocalAgentData());
    await Effect.runPromise(mac.sync.syncAccountData());

    const got = await Effect.runPromise(mac.chats.getChat("c1"));
    expect(got?.updatedAt).toBe(20);
    expect(got?.turns.map((t) => t.id)).toEqual(["u-0", "u-1", "a-1"]);
    // The account's answer stays, with the whole output this device had.
    expect(got?.turns[2]).toEqual({
      ...done,
      items: [{ kind: "step", step: { kind: "command", title: "ls" }, output: "abcdef" }],
    });
  });

  it("moves a chat that names its kind, from before agents had ids, to the account's agent of that kind", async () => {
    const mac = await device();
    const web = await device();
    await save(mac, chat("old", { provider: "openclaw" }));
    await save(mac, chat("gone", { provider: "codex" }));
    await Effect.runPromise(
      mac.settings.saveProviderSettings({
        selected: null,
        agents: [{ id: "oc", kind: "openclaw", name: "Claw", settings: {} as never }],
      }),
    );
    await Effect.runPromise(mac.sync.syncAccountData());
    await vi.advanceTimersByTimeAsync(400);
    await Effect.runPromise(web.sync.syncAccountData());

    expect((await Effect.runPromise(web.chats.getChat("old")))?.provider).toBe("oc");
    // No agent of that kind: it waits for one.
    expect((await Effect.runPromise(web.chats.getChat("gone")))?.provider).toBe("codex");
  });

  describe("a derived chat moved into its session's chat", () => {
    const session = { sessionId: "s1", sessionOwned: true };
    const original = (turns: ChatTurn[], patch: Partial<Chat> = {}) =>
      chat("original", { ...session, turns, ...patch });
    const derived = (turns: ChatTurn[], patch: Partial<Chat> = {}) =>
      chat("derived", { ...session, title: "Delivered", turns, ...patch });

    it("keeps what only the derived chat has, its agent's own runs too, once", async () => {
      const mac = await device();
      await save(mac, original([{ id: "u-1", role: "user", text: "Find a venue" }]));
      await save(
        mac,
        derived(
          [
            {
              id: "a-run:r0",
              role: "assistant",
              text: "Your 9am digest",
              delivered: { kind: "automation" },
            },
            { id: "a-run:1", role: "assistant", text: "Two options" },
            { id: "u-2", role: "user", text: "The first" },
            { id: "a-2", role: "assistant", text: "Booked" },
          ],
          { updatedAt: 50 },
        ),
      );
      await save(
        mac,
        original([
          { id: "u-1", role: "user", text: "Find a venue" },
          { id: "a-1", role: "assistant", text: "Two options" },
        ]),
        [{ id: "a-1", role: "assistant", text: "Two options" }],
      );

      const into = await Effect.runPromise(mac.chats.adoptChat("derived", "original", mac.owner));

      const ids = ["u-1", "a-1", "a-run:r0", "u-2", "a-2"];
      expect(into?.turns.map((t) => t.id)).toEqual(ids);
      expect(into?.updatedAt).toBe(50);
      expect(
        (await Effect.runPromise(mac.chats.getChat("original")))?.turns.map((t) => t.id),
      ).toEqual(ids);
      expect(await Effect.runPromise(mac.chats.getChat("derived"))).toBeNull();
      await Effect.runPromise(mac.sync.syncAccountData());
      const web = await device();
      await Effect.runPromise(web.sync.syncAccountData());
      expect(
        (await Effect.runPromise(web.chats.getChat("original")))?.turns.map((t) => t.id),
      ).toEqual(ids);
      expect(await Effect.runPromise(web.chats.getChat("derived"))).toBeNull();
    });

    it("keeps a turn the original got from another device just before", async () => {
      const mac = await device();
      const web = await device();
      await save(mac, original([{ id: "u-1", role: "user", text: "Find a venue" }]));
      await save(mac, derived([{ id: "a-run:r0", role: "assistant", text: "Digest" }]));
      await Effect.runPromise(mac.sync.syncAccountData());
      await Effect.runPromise(web.sync.syncAccountData());
      const said = { id: "u-web", role: "user", text: "From the web" } as const;
      await save(web, original([{ id: "u-1", role: "user", text: "Find a venue" }, said]), [said]);
      await Effect.runPromise(web.sync.syncAccountData());
      await Effect.runPromise(mac.sync.syncAccountData());

      await Effect.runPromise(mac.chats.adoptChat("derived", "original", mac.owner));
      await Effect.runPromise(mac.sync.syncAccountData());
      await Effect.runPromise(web.sync.syncAccountData());

      const ids = ["u-1", "u-web", "a-run:r0"];
      expect(
        (await Effect.runPromise(mac.chats.getChat("original")))?.turns.map((t) => t.id),
      ).toEqual(ids);
      expect(
        (await Effect.runPromise(web.chats.getChat("original")))?.turns.map((t) => t.id),
      ).toEqual(ids);
    });

    it("keeps a run's finished reply from the derived chat under the original's id", async () => {
      const mac = await device();
      const partial = { id: "a-1", role: "assistant", text: "Two" } as const;
      await save(mac, original([{ id: "u-1", role: "user", text: "Find a venue" }, partial]));
      const done = {
        id: "a-run:1",
        role: "assistant",
        text: "Two options",
        finishedAt: 20,
      } as const;
      await save(mac, derived([done]));

      const into = await Effect.runPromise(mac.chats.adoptChat("derived", "original", mac.owner));

      const merged = { ...done, id: "a-1" };
      expect(into?.turns).toEqual([{ id: "u-1", role: "user", text: "Find a venue" }, merged]);
      expect((await Effect.runPromise(mac.chats.getChat("original")))?.turns.at(-1)).toEqual(
        merged,
      );
      await Effect.runPromise(mac.sync.syncAccountData());
      const web = await device();
      await Effect.runPromise(web.sync.syncAccountData());
      expect((await Effect.runPromise(web.chats.getChat("original")))?.turns.at(-1)).toEqual(
        merged,
      );
    });

    it("doesn't take a save from before the move for removing what it moved", async () => {
      const mac = await device();
      const asked = { id: "u-1", role: "user", text: "Find a venue" } as const;
      await save(mac, original([asked]));
      await save(mac, derived([{ id: "a-run:r0", role: "assistant", text: "Digest" }]));
      await Effect.runPromise(mac.chats.adoptChat("derived", "original", mac.owner));

      const reply = { id: "a-1", role: "assistant", text: "Two options" } as const;
      await save(mac, original([asked, reply]), [reply]);
      expect(
        (await Effect.runPromise(mac.chats.getChat("original")))?.turns.map((t) => t.id),
      ).toEqual(["u-1", "a-run:r0", "a-1"]);

      await save(mac, original([asked, reply]), [], true, ["a-run:r0"]);
      expect(
        (await Effect.runPromise(mac.chats.getChat("original")))?.turns.map((t) => t.id),
      ).toEqual(["u-1", "a-1"]);
    });

    it("keeps what another device added to the derived chat before this one heard of it", async () => {
      const mac = await device();
      const web = await device();
      await save(mac, original([{ id: "u-1", role: "user", text: "Find a venue" }]));
      const digest = { id: "a-run:r0", role: "assistant", text: "Digest" } as const;
      await save(mac, derived([digest]));
      await Effect.runPromise(mac.sync.syncAccountData());
      await Effect.runPromise(web.sync.syncAccountData());
      const more = { id: "u-web", role: "user", text: "And tomorrow?" } as const;
      await save(web, derived([digest, more], { updatedAt: 60 }), [more]);
      await Effect.runPromise(web.sync.syncAccountData());

      await Effect.runPromise(mac.chats.adoptChat("derived", "original", mac.owner));
      await Effect.runPromise(mac.sync.syncAccountData());
      await Effect.runPromise(web.sync.syncAccountData());

      const ids = ["u-1", "a-run:r0", "u-web"];
      expect(
        (await Effect.runPromise(mac.chats.getChat("original")))?.turns.map((t) => t.id),
      ).toEqual(ids);
      expect(
        (await Effect.runPromise(web.chats.getChat("original")))?.turns.map((t) => t.id),
      ).toEqual(ids);
      expect(await Effect.runPromise(mac.chats.getChat("derived"))).toBeNull();
      expect(await Effect.runPromise(web.chats.getChat("derived"))).toBeNull();
    });

    it("deletes nothing when there's no chat to move it into", async () => {
      const mac = await device();
      await save(mac, derived([{ id: "a-run:r0", role: "assistant", text: "Digest" }]));
      await expect(
        Effect.runPromise(mac.chats.adoptChat("derived", "original", mac.owner)),
      ).rejects.toThrow();
      expect(
        (await Effect.runPromise(mac.chats.getChat("derived")))?.turns.map((t) => t.id),
      ).toEqual(["a-run:r0"]);
    });
  });
});
