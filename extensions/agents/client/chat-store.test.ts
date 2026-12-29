import { deliveredChatId } from "@otter/contracts/chats";
import { testPort } from "@otter/client/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { QueryClient } from "@tanstack/react-query";
import type { ChatListing } from "@otter/contracts/chats";
import type { Host, Notice } from "@otter/client/host";
import type { ChatEvent, ProviderSnapshot } from "./api.ts";

type Store = typeof import("./chat-store.ts");

const agent = {
  id: "agent-1",
  kind: "hermes",
  name: "Hermes",
  avatar: null,
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: 1,
  models: [],
  model: null,
  sessions: true,
  forks: true,
  titles: true,
  liveBrowser: false,
  otherSessions: false,
  settings: { enabled: true, model: "" },
} satisfies ProviderSnapshot;

const account = (id: string | null, accountDataId?: string) => ({
  user: id ? { id, email: `${id}@example.test`, name: null, picture: null } : null,
  ...(accountDataId && { accountDataId }),
  realtime: id ? "live" : "off",
});

/** Core as the bridge shows it: what each channel answers, and what it broadcasts. */
function fakeBridge() {
  const listeners = new Map<string, Set<(params: unknown) => void>>();
  const providers = () => ({ providers: [agent], kinds: [], others: [], selected: agent.id });
  const answers: Record<string, (params: any) => unknown> = {
    "otter:getState": () => account("a", "copy-a"),
    "chats:list": () => ({ chats: [] as ChatListing[], device: { id: "mac", name: "Mac" } }),
    "chats:get": () => null,
    "agent:providers": providers,
    "agent:channels": () => ({ channels: [], relayUrl: "" }),
    "agent:scheduled": () => [],
    "agent:updateSettings": providers,
    "agent:allowOpenClawOwner": providers,
    "mcp:removeAgent": () => undefined,
    "agent:steer": () => ({ accepted: true }),
    "agent:resume": () => ({ resumed: true }),
  };
  const invoke = vi.fn(async (channel: string, params?: unknown) =>
    channel in answers ? answers[channel](params) : { ok: true },
  );
  return {
    answers,
    invoke,
    listenerCount: (channel: string) => listeners.get(channel)?.size ?? 0,
    calls: (channel: string) =>
      invoke.mock.calls.filter(([c]) => c === channel).map(([, params]) => params as any),
    emit: (channel: string, params: object) =>
      listeners
        .get(channel)
        ?.forEach((listener) =>
          listener(channel === "otter:state" ? params : { owner: "copy-a", ...params }),
        ),
    bridge: {
      platform: "test",
      features: {},
      rpc: testPort(invoke),
      on: (channel: string, listener: (params: unknown) => void) => {
        const set = listeners.get(channel) ?? new Set();
        set.add(listener);
        listeners.set(channel, set);
        return () => set.delete(listener);
      },
    },
  };
}

function fakeHost(storage = new Map<string, string>()) {
  const leave = new Set<() => void>();
  const notices: Notice[] = [];
  let focused = true;
  const host: Host = {
    storage: {
      get: (key) => storage.get(key) ?? null,
      set: (key, value) => void storage.set(key, value),
    },
    focused: () => focused,
    onFocusChange: () => () => {},
    onLeave: (listener) => {
      leave.add(listener);
      return () => leave.delete(listener);
    },
    notice: (notice) => {
      notices.push(notice);
      return () => {};
    },
    agentMark: () => undefined,
  };
  return {
    host,
    storage,
    notices,
    leave: () => leave.forEach((listener) => listener()),
    setFocused: (value: boolean) => (focused = value),
  };
}

let core: ReturnType<typeof fakeBridge>;
let app: ReturnType<typeof fakeHost>;
let store: Store;

/** A fresh store, as on the app's launch, over what this device kept. */
async function launch(
  storage?: Map<string, string>,
  prepare?: (bridge: typeof core) => void,
): Promise<Store> {
  vi.resetModules();
  core = fakeBridge();
  prepare?.(core);
  app = fakeHost(storage);
  (globalThis as { desktopBridge?: unknown }).desktopBridge = core.bridge;
  const { setHost } = await import("@otter/client/host");
  setHost(app.host);
  const chats = await import("./chat-store.ts");
  chats.startChats();
  chats.followChats();
  await settle();
  chats.followAgents([agent]);
  await settle();
  return chats;
}

const settle = () => vi.advanceTimersByTimeAsync(0);

const chat = (id: string) => store.useChats.getState().conversations.find((c) => c.id === id)!;
const turn = (chatId: string, turnId: string) => chat(chatId).turns.find((t) => t.id === turnId)!;

function send(chatId: string, text: string, followUp: "queue" | "steer" = "queue") {
  store.sendMessage(
    {
      id: crypto.randomUUID(),
      convoId: chatId,
      provider: agent.id,
      question: text,
      input: text,
      title: store.clampTitle(text),
    },
    followUp,
  );
}

/** Starts a turn in a new chat: the chat and the turn's request id. */
async function running(text = "Hello there") {
  const id = store.newChat(agent.id);
  send(id, text);
  await settle();
  return { id, request: store.useChats.getState().runs[id].requestId };
}

const event = (e: ChatEvent) => core.emit("agent:chatEvent", e);

function saveGate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

beforeEach(async () => {
  vi.useFakeTimers();
  store = await launch();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("the chat store", () => {
  it("keeps a sign-in event that overtakes the initial account read", async () => {
    const read = saveGate();
    store = await launch(undefined, (bridge) => {
      bridge.answers["otter:getState"] = async () => {
        await read.promise;
        return account("a", "copy-a");
      };
    });
    expect(core.calls("chats:list")).toEqual([]);
    core.emit("otter:state", account("b", "copy-b"));
    await settle();
    const owner = store.useChats.getState().owner;
    expect(owner).toMatchObject({ id: "copy-b", userId: "b" });
    const id = store.newChat(agent.id);
    store.setDraft(id, "B's draft");
    core.emit("otter:state", { ...account("b", "copy-b"), realtime: "connecting" });
    read.resolve();
    await settle();
    expect(store.useChats.getState().owner).toBe(owner);
    expect(store.useChats.getState().drafts[id]).toBe("B's draft");
    expect(core.calls("chats:list")).toEqual([{ owner: "copy-b" }]);
  });

  it("ignores unowned drafts and malformed per-copy storage without blocking sign-in", async () => {
    store = await launch(
      new Map([
        ["gmail:chat-drafts", JSON.stringify({ legacy: "unowned" })],
        [
          "gmail:chat-new-drafts",
          JSON.stringify([{ id: "legacy", provider: agent.id, createdAt: 1 }]),
        ],
        ["gmail:chat-drafts:copy-a", JSON.stringify({ invalid: 42, good: "editable" })],
        [
          "gmail:chat-new-drafts:copy-a",
          JSON.stringify([null, { id: "good", provider: agent.id, createdAt: 1 }]),
        ],
        ["gmail:chat-pending:copy-a", JSON.stringify([{ chat: { id: "broken" }, turns: [] }])],
        ["gmail:chat-open-requests:copy-a", "{invalid"],
      ]),
    );
    expect(store.useChats.getState()).toMatchObject({ ready: true, drafts: { good: "editable" } });
    expect(chat("good")).toBeDefined();
    expect(chat("legacy")).toBeUndefined();
    expect(store.useChats.getState().drafts).toEqual({ good: "editable" });
    expect(core.calls("chats:save")).toHaveLength(0);
  });

  it("scopes untagged events to a worker predating account copy ids", async () => {
    store = await launch(undefined, (bridge) => {
      bridge.answers["otter:getState"] = () => account("a");
    });
    const { request, id } = await running();
    expect(core.calls("agent:send")[0]).not.toHaveProperty("owner");
    core.emit("agent:chatEvent", {
      requestId: request,
      owner: undefined,
      type: "delta",
      text: "Old worker",
    });
    expect(turn(id, `a-${request}`).items).toEqual([{ kind: "text", text: "Old worker" }]);
    core.emit("otter:state", account("a", "copy-a"));
    await settle();
    expect(chat(id)).toBeUndefined();
    const next = await running();
    expect(core.calls("agent:send")[1]).toHaveProperty("owner", "copy-a");
    core.emit("agent:chatEvent", {
      requestId: next.request,
      owner: undefined,
      type: "delta",
      text: "Old worker",
    });
    expect(turn(next.id, `a-${next.request}`).items ?? []).toEqual([]);
  });

  it("adds the initiating copy to agent object requests without changing the caller's payload", async () => {
    const { agentApi } = await import("./api.ts");
    const { agentClientFor } = await import("./agent-client.ts");
    const extension = agentClientFor<{
      "agent:allowOpenClawOwner"(params: { agent: string }): void;
    }>();
    const settings = { selected: agent.id };
    const params = { agent: agent.id };
    await agentApi.updateSettings(settings);
    await extension("agent:allowOpenClawOwner", params);
    expect(core.calls("agent:updateSettings")).toEqual([{ ...settings, owner: "copy-a" }]);
    expect(core.calls("agent:allowOpenClawOwner")).toEqual([{ ...params, owner: "copy-a" }]);
    expect(settings).not.toHaveProperty("owner");
    expect(params).not.toHaveProperty("owner");
    core.emit("otter:state", account("b", "copy-b"));
    await extension("agent:allowOpenClawOwner", params);
    expect(core.calls("agent:allowOpenClawOwner")[1]).toEqual({ ...params, owner: "copy-b" });
    await agentApi.providers();
    await agentApi.refreshProviders();
    await agentApi.channels();
    await agentApi.scheduledTasks();
    for (const channel of [
      "agent:providers",
      "agent:refreshProviders",
      "agent:channels",
      "agent:scheduled",
    ]) {
      expect(core.calls(channel)).toEqual([undefined]);
    }
    await agentApi.removeConnectedAgent("test");
    expect(core.calls("mcp:removeAgent")).toEqual([{ id: "test" }]);
  });

  it("shares one live providers subscription per query client and ignores stale snapshots", async () => {
    const { followProviderChanges, providersKey } = await import("./agent-providers.ts");
    const qc = new QueryClient();
    const off = followProviderChanges(qc);
    const offOther = followProviderChanges(qc);
    expect(core.listenerCount("agent:providersChanged")).toBe(1);
    const snapshot = { kinds: [], providers: [agent], others: [], selected: agent.id };
    core.emit("agent:providersChanged", snapshot);
    expect(qc.getQueryData(providersKey())).toMatchObject(snapshot);
    off();
    core.emit("otter:state", account("b", "copy-b"));
    core.emit("agent:providersChanged", snapshot);
    core.emit("agent:providersChanged", { ...snapshot, owner: undefined });
    expect(qc.getQueryData(providersKey())).toBeUndefined();
    core.emit("agent:providersChanged", {
      providers: [],
      kinds: [],
      others: [],
      selected: null,
      owner: "copy-b",
    });
    expect(qc.getQueryData(providersKey())).toMatchObject({ providers: [] });
    offOther();
    expect(core.listenerCount("agent:providersChanged")).toBe(0);
    qc.clear();
  });

  it("does not remove an agent after the lookup outlives its account", async () => {
    const { agentApi } = await import("./api.ts");
    const read = saveGate();
    core.answers["agent:providers"] = async () => {
      await read.promise;
      return { providers: [agent], others: [], kinds: [], selected: agent.id };
    };
    const removing = agentApi.remove(agent.id);
    core.emit("otter:state", account("b", "copy-b"));
    read.resolve();
    await expect(removing).rejects.toThrow("account changed");
    expect(core.calls("agent:remove")).toEqual([]);
  });

  it("discards a new chat when the account changes during its save debounce", async () => {
    const accepted = saveGate();
    core.answers["agent:send"] = async () => {
      await accepted.promise;
      return { ok: true };
    };
    const { id, request } = await running("Private to A");
    store.setDraft(id, "A's next question");
    send(id, "Also private");
    core.emit("otter:state", account(null));
    core.emit("otter:state", account("b", "copy-b"));
    accepted.resolve();
    event({ requestId: request, type: "done", responseId: null });
    await vi.advanceTimersByTimeAsync(2000);
    expect(core.calls("chats:save")).toEqual([]);
    expect(core.calls("agent:send")).toHaveLength(1);
    expect(chat(id)).toBeUndefined();
    expect(store.useChats.getState()).toMatchObject({ drafts: {}, runs: {}, queue: [] });
    expect(JSON.stringify([...app.storage])).not.toContain("private");
  });

  it("keeps what an opened session said when a run in it is followed before that's read", async () => {
    const read = saveGate();
    core.answers["agent:sessionMessages"] = async () => {
      await read.promise;
      return [
        { role: "user", text: "Earlier" },
        { role: "assistant", text: "Then." },
      ];
    };
    const id = store.openServerSession(
      {
        id: "session-live",
        title: "Live",
        source: "hermes",
        messageCount: 1,
        preview: "",
        lastActive: 123,
      },
      agent.id,
      agent.name,
    )!;
    core.emit("agent:runStarted", {
      provider: agent.id,
      sessionId: "session-live",
      requestId: "run:2",
    });
    await settle();
    expect(chat(id)?.turns.map((turn) => turn.id)).toEqual(["a-run:2"]);
    read.resolve();
    await settle();
    expect(chat(id)?.turns.map((turn) => turn.id)).toEqual(["h-0", "h-1", "a-run:2"]);
  });

  it("ignores a delayed Hermes session read even if the new account has no agents", async () => {
    const read = saveGate();
    core.answers["agent:sessionMessages"] = async () => {
      await read.promise;
      return [{ role: "user", text: "A's previous message" }];
    };
    store.openServerSession(
      {
        id: "session-a",
        title: "Only A",
        source: "hermes",
        messageCount: 1,
        preview: "",
        lastActive: 123,
      },
      agent.id,
      agent.name,
    );
    await settle();
    expect(core.calls("agent:sessionMessages")).toHaveLength(1);
    core.emit("otter:state", account(null));
    core.emit("otter:state", account("b", "copy-b"));
    store.followAgents([]);
    read.resolve();
    await vi.advanceTimersByTimeAsync(2000);
    expect(core.calls("chats:save")).toEqual([]);
    expect(store.useChats.getState().hydrating).toBeNull();
    expect(store.useChats.getState().conversations.some((c) => c.sessionId === "session-a")).toBe(
      false,
    );
  });

  it("reports a watched session again under its new owner without sending the old presence there", async () => {
    const first = await running();
    event({ requestId: first.request, type: "session", sessionId: "same" });
    store.watchChat(first.id);
    core.emit("otter:state", account(null));
    core.emit("otter:state", account("b", "copy-b"));
    await settle();
    const second = await running();
    core.emit("agent:chatEvent", {
      requestId: second.request,
      owner: "copy-b",
      type: "session",
      sessionId: "same",
    });
    store.watchChat(second.id);
    expect(core.calls("agent:watching")).toMatchObject([
      { session: "same", owner: "copy-a" },
      { session: "same", owner: "copy-b" },
    ]);
  });

  it("hides an unsaved chat on expiry and saves it when its own account returns", async () => {
    const accepted = saveGate();
    core.answers["agent:send"] = async () => {
      await accepted.promise;
      return { ok: true };
    };
    const { id } = await running("Remember on reconnect");
    core.emit("otter:state", account(null, "copy-a"));
    await vi.advanceTimersByTimeAsync(2000);
    expect(core.calls("chats:save")).toEqual([]);
    expect(chat(id)).toBeUndefined();
    core.emit("otter:state", account("a", "copy-a"));
    accepted.resolve();
    await vi.advanceTimersByTimeAsync(2000);
    expect(core.calls("chats:save")).toEqual([
      expect.objectContaining({
        owner: "copy-a",
        chat: expect.objectContaining({ id }),
        turns: expect.arrayContaining([expect.objectContaining({ text: "Remember on reconnect" })]),
      }),
    ]);
  });

  it("checkpoints just the unacknowledged turn on expiry and drains it once after a reload", async () => {
    const { request, id } = await running();
    event({ requestId: request, type: "delta", text: "Still streaming" });
    expect(app.storage.has("gmail:chat-pending:copy-a")).toBe(false);
    core.emit("otter:state", account(null, "copy-a"));
    const key = "gmail:chat-pending:copy-a";
    const pending = JSON.parse(app.storage.get(key)!);
    expect(pending).toMatchObject([
      { chat: { id }, turns: [{ id: `a-${request}`, items: [{ text: "Still streaming" }] }] },
    ]);
    expect(pending[0].turns).toHaveLength(1);
    const ack = saveGate();
    store = await launch(app.storage, (bridge) => {
      bridge.answers["otter:getState"] = () => account(null, "copy-a");
      bridge.answers["chats:save"] = () => ack.promise;
    });
    expect(core.calls("chats:save")).toHaveLength(0);
    core.emit("otter:state", account("a", "copy-a"));
    core.emit("otter:state", account("a", "copy-a"));
    const flush = store.flushChats();
    await settle();
    expect(core.calls("chats:list")).toEqual([]);
    expect(core.calls("chats:save")).toEqual([
      { ...pending[0], owner: "copy-a", recovering: true },
    ]);
    expect(app.storage.get(key)).toBeTruthy();
    ack.resolve();
    await flush;
    await settle();
    expect(app.storage.get(key)).toBe("");
    expect(core.calls("chats:list")).toEqual([{ owner: "copy-a" }]);
    await store.flushChats();
    expect(core.calls("chats:save")).toHaveLength(1);
  });

  it("forgets an expired copy's checkpoint and drafts on discard, even if the user signs back in", async () => {
    const { request, id } = await running("Private");
    store.setDraft(id, "Also private");
    event({ requestId: request, type: "delta", text: "Private answer" });
    core.emit("otter:state", account(null, "copy-a"));
    expect(app.storage.get("gmail:chat-pending:copy-a")).toContain("Private answer");
    expect(app.storage.get("gmail:chat-drafts:copy-a")).toContain("Also private");
    core.emit("otter:state", account(null));
    core.emit("otter:state", account("a", "replacement-a"));
    await vi.advanceTimersByTimeAsync(2000);
    expect(core.calls("chats:save")).toHaveLength(1);
    expect(JSON.stringify([...app.storage]).toLowerCase()).not.toContain("private");
    expect(store.useChats.getState().drafts).toEqual({});
    expect(chat(id)).toBeUndefined();
  });

  it("preserves another window's pending chat and retries only the unacknowledged one", async () => {
    const key = "gmail:chat-pending:copy-a";
    const { request } = await running();
    const other = {
      ...core.calls("chats:save")[0],
      chat: { ...core.calls("chats:save")[0].chat, id: "other" },
    };
    app.storage.set(key, JSON.stringify([other]));
    event({ requestId: request, type: "delta", text: "In this window" });
    core.emit("otter:state", account(null, "copy-a"));
    expect(JSON.parse(app.storage.get(key)!)).toHaveLength(2);
    let fail = true;
    store = await launch(app.storage, (bridge) => {
      bridge.answers["chats:save"] = ({ chat }) => {
        if (fail && chat.id !== "other") throw new Error("device offline");
      };
    });
    expect(store.useChats.getState().ready).toBe(true);
    expect(JSON.parse(app.storage.get(key)!)).toHaveLength(1);
    expect(app.storage.get(key)).toContain("In this window");
    await expect(store.flushChats()).rejects.toThrow("device offline");
    fail = false;
    await store.flushChats();
    expect(app.storage.get(key)).toBe("");
    expect(core.calls("chats:save").filter((call) => call.chat.id === "other")).toHaveLength(1);
  });

  it("keeps the other window's pending reply when this window only pins the same chat", async () => {
    const key = "gmail:chat-pending:copy-a";
    const { id, request } = await running();
    const { chat: metadata, turnIds } = core.calls("chats:save")[0];
    const reply = { id: `a-${request}`, role: "assistant", text: "Other window" };
    app.storage.set(
      key,
      JSON.stringify([{ chat: metadata, turns: [reply], turnIds, removed: [], settled: false }]),
    );
    await store.pinChat(id, true, 123);
    core.emit("otter:state", account(null, "copy-a"));
    expect(JSON.parse(app.storage.get(key)!)).toMatchObject([
      { chat: { id, pinnedAt: 123 }, turns: [reply], turnIds },
    ]);
    core.emit("otter:state", account("a", "copy-a"));
    await settle();
    expect(core.calls("chats:save").at(-1)).toMatchObject({
      recovering: true,
      owner: "copy-a",
      chat: { id, pinnedAt: 123 },
      turns: [reply],
    });
    expect(app.storage.get(key)).toBe("");
  });

  it("refuses an update if its flush turned into a memory-only checkpoint", async () => {
    const saving = saveGate();
    core.answers["chats:save"] = () => saving.promise;
    await running();
    app.host.storage.set = () => {
      throw new Error("storage full");
    };
    const flush = store.flushChats();
    const result = expect(flush).rejects.toThrow("Sign back in");
    await settle();
    core.emit("otter:state", account(null, "copy-a"));
    saving.resolve();
    await result;
  });

  it("does not drain more old checkpoints or clear the new copy's work after a delayed acknowledgment", async () => {
    const first = await running();
    const second = await running();
    event({ requestId: first.request, type: "delta", text: "First" });
    event({ requestId: second.request, type: "delta", text: "Second" });
    core.emit("otter:state", account(null, "copy-a"));
    const gate = saveGate();
    core.answers["chats:save"] = ({ recovering }) => (recovering ? gate.promise : undefined);
    core.invoke.mockClear();
    core.emit("otter:state", account("a", "copy-a"));
    await settle();
    expect(core.calls("chats:save")).toHaveLength(1);
    core.emit("otter:state", account("b", "copy-b"));
    await settle();
    const third = await running("B's work");
    core.emit("agent:chatEvent", {
      requestId: third.request,
      owner: "copy-b",
      type: "delta",
      text: "Third",
    });
    core.emit("otter:state", account(null, "copy-b"));
    gate.resolve();
    await settle();
    expect(core.calls("chats:save").map((call) => call.owner)).toEqual(["copy-a", "copy-b"]);
    expect(app.storage.get("gmail:chat-pending:copy-a")).toBe("");
    expect(app.storage.get("gmail:chat-pending:copy-b")).toContain("Third");
  });

  it.each(["full storage", "disabled storage", "oversize checkpoint"])(
    "keeps unsaved changes in memory on %s",
    async (failure) => {
      const { request } = await running();
      if (failure === "full storage")
        app.host.storage.set = () => {
          throw new Error("storage full");
        };
      if (failure === "disabled storage") app.host.storage.set = () => {};
      const text = failure === "oversize checkpoint" ? "x".repeat(1_000_001) : "Unsaved";
      event({ requestId: request, type: "delta", text });
      core.emit("otter:state", account(null, "copy-a"));
      expect(app.storage.get("gmail:chat-pending:copy-a")).toBeFalsy();
      await expect(store.flushChats()).rejects.toThrow("Sign back in");
      core.emit("otter:state", account("a", "copy-a"));
      await settle();
      expect(core.calls("chats:save")).toHaveLength(2);
      expect(core.calls("chats:save")[1].turns[0].items[0].text).toBe(text);
      await store.flushChats();
    },
  );

  it("does not apply an old listing or a deferred read to the next account's same chat id", async () => {
    const listing = {
      id: "shared",
      title: "Only A",
      provider: agent.id,
      sessionId: "shared",
      sessionOwned: true,
      lastResponseId: null,
      device: null,
      createdAt: 1,
      updatedAt: 1,
      tabs: [],
    };
    const delayedList = saveGate();
    const delayedRead = saveGate();
    const nextRead = saveGate();
    core.answers["chats:list"] = async ({ owner }) => {
      if (owner === "copy-a") await delayedList.promise;
      return {
        chats: [{ ...listing, title: owner === "copy-a" ? "Only A" : "Only B" }],
        device: { id: "mac", name: "Mac" },
      };
    };
    core.answers["chats:get"] = async ({ owner }) => {
      await (owner === "copy-a" ? delayedRead.promise : nextRead.promise);
      return {
        ...listing,
        title: owner === "copy-a" ? "Only A" : "Only B",
        turns: [{ id: "u", role: "user", text: owner }],
      };
    };
    core.emit("chats:changed", { ids: ["shared"] });
    await vi.advanceTimersByTimeAsync(200);
    const readA = store.loadChat("shared");
    core.emit("notification:action", { id: "reply", chat: "shared", reply: "A private reply" });
    core.emit("otter:state", account("b", "copy-b"));
    await settle();
    const readB = store.loadChat("shared");
    delayedList.resolve();
    delayedRead.resolve();
    await readA;
    await settle();
    expect(chat("shared")).toMatchObject({ title: "Only B", loaded: false, turns: [] });
    expect(store.loadChat("shared")).toBe(readB);
    nextRead.resolve();
    await readB;
    expect(turn("shared", "u").text).toBe("copy-b");
    expect(core.calls("agent:send")).toEqual([]);
    expect(core.calls("chats:get")).toEqual([
      { id: "shared", owner: "copy-a" },
      { id: "shared", owner: "copy-b" },
    ]);
  });

  it("drops delayed runs, notification actions and fork completions when the owner changes", async () => {
    const { request, id } = await running();
    event({ requestId: request, type: "session", sessionId: "old" });
    const done = saveGate();
    core.answers["agent:fork"] = async () => {
      await done.promise;
      return "forked";
    };
    const fork = store.forkChat(id, `a-${request}`);
    const open = vi.fn();
    store.showAgentInAppNotice(
      { owner: "copy-a", id: "n", kind: "message", title: "Private", chat: id },
      open,
    );
    expect(core.calls("agent:fork")).toHaveLength(1);
    core.emit("otter:state", account("b", "copy-b"));
    const run = {
      provider: agent.id,
      requestId: "r",
      sessionId: "cron",
      chat: { title: "Only A" },
    };
    core.emit("agent:runStarted", run);
    core.emit("agent:runStarted", { ...run, owner: undefined });
    core.emit("notification:action", { id: "n", chat: id, reply: "Only A" });
    core.emit("chats:changed", { ids: [] });
    app.notices.at(-1)!.action!.run();
    done.resolve();
    expect(await fork).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2000);
    expect(open).not.toHaveBeenCalled();
    expect(core.calls("chats:get")).toEqual([]);
    expect(core.calls("chats:list")).toHaveLength(2);
    expect(core.calls("agent:resume")).toEqual([]);
    expect(core.calls("chats:save")).toHaveLength(1);
    core.emit("agent:runStarted", { ...run, owner: "copy-b", chat: { title: "Only B" } });
    await settle();
    expect(chat(`${agent.id}-cron`).title).toBe("Only B");
    expect(core.calls("agent:resume")).toHaveLength(1);
  });

  it("keeps what an agent left running to the account it's for, and only in memory", async () => {
    await running();
    const left = {
      provider: agent.id,
      work: [{ sessionId: "s", waiting: false, commands: [{ id: "1", title: "Only A" }] }],
    };
    core.emit("agent:backgroundWork", { ...left, owner: "copy-b" });
    expect(store.useChats.getState().background).toEqual({});
    core.emit("agent:backgroundWork", { ...left, owner: "copy-a" });
    expect(store.useChats.getState().background).toEqual({ [agent.id]: left.work });
    await vi.advanceTimersByTimeAsync(2000);
    expect(JSON.stringify(core.calls("chats:save"))).not.toContain("Only A");
    core.emit("otter:state", account("b", "copy-b"));
    expect(store.useChats.getState().background).toEqual({});
  });

  it("only reports failed forks to the sign-in that asked for them", async () => {
    const { request, id } = await running();
    event({ requestId: request, type: "session", sessionId: "private" });
    const fail = () => {
      throw new Error("Old session detail");
    };
    core.answers["agent:fork"] = fail;
    await expect(store.forkChat(id, `a-${request}`)).rejects.toThrow("Old session detail");
    const gate = saveGate();
    core.answers["agent:fork"] = () => gate.promise.then(fail);
    core.answers["chats:get"] = () => gate.promise.then(fail);
    core.answers["chats:search"] = () => gate.promise.then(fail);
    const fork = store.forkChat(id, `a-${request}`);
    const load = store.loadChat(id);
    const search = store.searchChatMessages("secret");
    core.emit("otter:state", account(null, "copy-a"));
    core.emit("otter:state", account("a", "copy-a"));
    gate.resolve();
    await expect(fork).resolves.toBeUndefined();
    await expect(load).resolves.toBeUndefined();
    await expect(search).resolves.toEqual([]);
    expect(app.notices).toEqual([]);
  });

  it("keeps mounted chat previews loaded when they exceed the cache limit", async () => {
    const listings: ChatListing[] = Array.from({ length: 10 }, (_, index) => ({
      id: `chat-${index}`,
      title: `Chat ${index}`,
      provider: agent.id,
      sessionId: null,
      sessionOwned: true,
      lastResponseId: null,
      device: null,
      createdAt: 1,
      updatedAt: 1,
      tabs: [],
    }));
    core.answers["chats:list"] = () => ({ chats: listings, device: { id: "mac", name: "Mac" } });
    core.answers["chats:get"] = ({ id }) => ({
      ...listings.find((listing) => listing.id === id),
      turns: [],
    });
    core.emit("chats:changed", { ids: [] });
    await vi.advanceTimersByTimeAsync(200);

    const previews = listings.slice(0, 9);
    const releases = previews.map(({ id }) => store.retainChat(id));
    const releaseLongPress = store.retainChat("chat-0");
    await Promise.all(previews.map(({ id }) => store.loadChat(id)));
    expect(previews.every(({ id }) => chat(id).loaded)).toBe(true);

    releases.forEach((release) => release());
    await store.loadChat("chat-9");
    expect(chat("chat-0").loaded).toBe(true);
    expect(chat("chat-1").loaded).toBe(false);

    releaseLongPress();
    await store.loadChat("chat-1");
    expect(chat("chat-0").loaded).toBe(false);
  });

  it("starts a turn, names the chat, and follows its events to the finished reply", async () => {
    const { id, request } = await running("Plan my week");
    expect(core.calls("agent:send")).toEqual([
      expect.objectContaining({
        owner: "copy-a",
        provider: agent.id,
        requestId: request,
        input: "Plan my week",
      }),
    ]);
    expect(chat(id).title).toBe("Plan my week");
    expect(chat(id).openRequest).toBe(request);
    expect(chat(id).turns.map((t) => t.id)).toEqual([`u-${request}`, `a-${request}`]);

    event({ requestId: request, type: "session", sessionId: "s1" });
    event({ requestId: request, type: "delta", text: "Looking" });
    event({
      requestId: request,
      type: "tool",
      id: "t1",
      step: { kind: "read", title: "Calendar" },
    });
    event({ requestId: request, type: "toolResult", id: "t1", output: "3 events" });
    event({ requestId: request, type: "delta", text: "Three " });
    event({ requestId: request, type: "delta", text: "meetings." });
    event({ requestId: request, type: "done", responseId: null });

    expect(chat(id).sessionId).toBe("s1");
    const reply = turn(id, `a-${request}`);
    expect(reply.items).toEqual([
      { kind: "text", text: "Looking" },
      { kind: "step", id: "t1", step: { kind: "read", title: "Calendar" }, output: "3 events" },
      { kind: "text", text: "Three meetings." },
    ]);
    expect(reply.finishedAt).toBeTypeOf("number");
    expect(store.useChats.getState().runs[id]).toBeUndefined();
    expect(chat(id).openRequest).toBeNull();
    expect(store.useChats.getState().unseen.has(id)).toBe(true);
  });

  it("queues a follow-up until the turn ends, or steers the turn with it", async () => {
    const { id, request } = await running();
    send(id, "And then?");
    expect(store.useChats.getState().queue.map((m) => m.question)).toEqual(["And then?"]);
    expect(core.calls("agent:send")).toHaveLength(1);

    send(id, "Shorter, please", "steer");
    await settle();
    expect(core.calls("agent:steer")).toEqual([
      { owner: "copy-a", provider: agent.id, requestId: request, input: "Shorter, please" },
    ]);
    expect(chat(id).turns.find((t) => t.text === "Shorter, please")?.intent).toBe("steer");

    event({ requestId: request, type: "done", responseId: null });
    await settle();
    expect(store.useChats.getState().queue).toEqual([]);
    expect(core.calls("agent:send").map((p) => p.input)).toEqual(["Hello there", "And then?"]);
  });

  it("queues a steer the agent refuses", async () => {
    const { id } = await running();
    core.answers["agent:steer"] = () => ({ accepted: false });
    send(id, "Shorter, please", "steer");
    await settle();
    expect(store.useChats.getState().queue.map((m) => m.question)).toEqual(["Shorter, please"]);
    expect(chat(id).turns.some((t) => t.text === "Shorter, please")).toBe(false);
  });

  it("sends a queued message into the turn, or edits it in the composer", async () => {
    const { id, request } = await running();
    store.setDraft(id, "half a thought");
    send(id, "Second");
    const queued = store.useChats.getState().queue[0];
    store.editQueued(queued.id);
    expect(store.useChats.getState().drafts[id]).toBe("Second");
    store.updateQueued(queued.id, "Second, edited");
    store.cancelQueuedEdit(id);
    expect(store.useChats.getState().drafts[id]).toBe("half a thought");

    store.steerQueued(queued.id);
    await settle();
    expect(core.calls("agent:steer")).toEqual([
      { owner: "copy-a", provider: agent.id, requestId: request, input: "Second, edited" },
    ]);
    expect(chat(id).turns.find((t) => t.text === "Second, edited")?.intent).toBe("promoted");
  });

  it("routes identical card ids to their own runs and ignores replies to superseded cards", async () => {
    const first = await running();
    const second = await running();
    const ask = (requestId: string) => {
      event({
        requestId,
        type: "approval",
        approval: { id: "card", kind: "command", title: "Run tests", choices: ["once", "deny"] },
      });
      event({
        requestId,
        type: "question",
        question: { id: "card", expiresAt: Date.now() + 60_000, questions: [] },
      });
    };
    ask(first.request);
    ask(second.request);
    const { approvals, questions } = store.useChats.getState();
    expect(approvals.map((a) => a.requestId)).toEqual([first.request, second.request]);
    expect(questions.map((q) => q.requestId)).toEqual([first.request, second.request]);
    const gate = saveGate();
    core.answers["agent:respondApproval"] = core.answers["agent:answerQuestion"] = () =>
      gate.promise.then(() => ({ ok: true }));
    const replying = Promise.all([
      store.respondApproval(approvals[1], "once"),
      store.answerQuestion(questions[1], { q: ["B"] }),
    ]);
    event({ requestId: second.request, type: "approvalResolved", approvalId: "card" });
    event({ requestId: second.request, type: "questionResolved", questionId: "card" });
    expect(store.useChats.getState().approvals).toEqual([approvals[0]]);
    expect(store.useChats.getState().questions).toEqual([questions[0]]);
    ask(second.request);
    gate.resolve();
    await replying;
    await store.respondApproval(approvals[1], "deny");
    await store.answerQuestion(questions[1], null);
    expect(core.calls("agent:respondApproval")).toEqual([
      {
        owner: "copy-a",
        provider: agent.id,
        requestId: second.request,
        approvalId: "card",
        decision: "once",
      },
    ]);
    expect(core.calls("agent:answerQuestion")).toEqual([
      {
        owner: "copy-a",
        provider: agent.id,
        requestId: second.request,
        questionId: "card",
        answers: { q: ["B"] },
      },
    ]);
    expect(store.useChats.getState().approvals).toHaveLength(2);
    expect(store.useChats.getState().questions).toHaveLength(2);
    core.emit("notification:action", {
      id: `${agent.id}:${second.request}:approval:card`,
      action: "Approve",
    });
    await settle();
    expect(store.useChats.getState().approvals).toEqual([approvals[0]]);
  });

  it("asks for an approval and takes the answer", async () => {
    const { id, request } = await running();
    event({ requestId: request, type: "session", sessionId: "s1" });
    event({
      requestId: request,
      type: "approval",
      approval: { id: "ap1", kind: "command", title: "Run tests", choices: ["once", "deny"] },
    });
    expect(store.useChats.getState().approvals).toHaveLength(1);
    expect(core.calls("agent:notifyAsk")).toEqual([
      expect.objectContaining({ kind: "approval", title: "Run tests", chat: id, viewing: false }),
    ]);

    await store.respondApproval(store.useChats.getState().approvals[0], "once");
    expect(core.calls("agent:respondApproval")).toEqual([
      {
        owner: "copy-a",
        provider: agent.id,
        requestId: request,
        approvalId: "ap1",
        decision: "once",
      },
    ]);
    expect(store.useChats.getState().approvals).toEqual([]);
    expect(core.calls("agent:noteResolved")).toEqual([
      { owner: "copy-a", session: "s1", id: "approval:ap1" },
    ]);
  });

  it("asks a question and takes the answer, or says it couldn't send it", async () => {
    const { request } = await running();
    const question = (id: string) =>
      event({
        requestId: request,
        type: "question",
        question: {
          id,
          expiresAt: Date.now() + 60_000,
          questions: [
            {
              id: "q",
              header: "Which?",
              question: "Pick one",
              options: [{ label: "A" }, { label: "B" }],
              multiSelect: false,
              secret: false,
            },
          ],
        },
      });
    question("qu1");
    expect(core.calls("agent:notifyAsk").at(-1)).toMatchObject({
      kind: "question",
      title: "Which?",
      options: ["A", "B"],
    });
    await store.answerQuestion(store.useChats.getState().questions[0], { q: ["A"] });
    expect(core.calls("agent:answerQuestion")).toEqual([
      {
        owner: "copy-a",
        provider: agent.id,
        requestId: request,
        questionId: "qu1",
        answers: { q: ["A"] },
      },
    ]);
    expect(store.useChats.getState().questions).toEqual([]);

    question("qu2");
    core.answers["agent:answerQuestion"] = () => Promise.reject(new Error("gone"));
    await store.answerQuestion(store.useChats.getState().questions[0], null);
    expect(store.useChats.getState().questions).toHaveLength(1);
    expect(app.notices).toEqual([
      expect.objectContaining({ tone: "error", title: "Couldn't send the answer", body: "gone" }),
    ]);
  });

  it("shows an agent's notice in the app while it's in front, and closes it with its chat", async () => {
    const close = vi.fn();
    app.host.notice = (notice) => {
      app.notices.push(notice);
      return close;
    };
    const open = vi.fn();
    store.showAgentInAppNotice(
      { id: "n1", owner: "copy-a", kind: "question", title: "A question", chat: "c1" },
      open,
    );
    expect(app.notices).toEqual([
      expect.objectContaining({ tone: "warning", title: "A question", timeout: 12_000 }),
    ]);
    app.notices[0].action!.run();
    expect(open).toHaveBeenCalledWith("c1");
    store.showChat("c1");
    expect(close).toHaveBeenCalled();
    expect(core.calls("agent:dismissNotification")).toEqual([{ owner: "copy-a", chat: "c1" }]);

    app.setFocused(false);
    store.showAgentInAppNotice(
      { id: "n2", owner: "copy-a", kind: "finished", title: "Done" },
      open,
    );
    expect(app.notices).toHaveLength(1);
  });

  it("stops a turn", async () => {
    const { id, request } = await running();
    store.stopRun(id);
    expect(core.calls("agent:cancel")).toEqual([
      { owner: "copy-a", provider: agent.id, requestId: request },
    ]);
    event({ requestId: request, type: "error", message: "cancelled" });
    expect(turn(id, `a-${request}`).error).toBe("Stopped.");
    expect(store.useChats.getState().runs[id]).toBeUndefined();
    expect(store.useChats.getState().retries).toEqual({});
  });

  it("says what the agent refused, naming the file", async () => {
    const { id, request } = await running();
    event({
      requestId: request,
      type: "error",
      message: "refused: Hermes can't read Synthetic-Tax-Return-2026.pdf: its API takes images.",
    });
    expect(turn(id, `a-${request}`).error).toBe(
      "Hermes can't read Synthetic-Tax-Return-2026.pdf: its API takes images.",
    );
  });

  it("sends a failed message again in place of the failed exchange", async () => {
    const { id, request } = await running("Try this");
    event({ requestId: request, type: "error", message: "unreachable" });
    expect(turn(id, `a-${request}`).error).toBe("Can't reach Hermes. Are you on Tailscale?");
    expect(Object.keys(store.useChats.getState().retries)).toEqual([`a-${request}`]);

    store.retryTurn(`a-${request}`);
    await settle();
    const again = store.useChats.getState().runs[id].requestId;
    expect(again).not.toBe(request);
    expect(chat(id).turns.map((t) => t.id)).toEqual([`u-${again}`, `a-${again}`]);
    expect(core.calls("agent:send").map((p) => p.input)).toEqual(["Try this", "Try this"]);
    expect(store.useChats.getState().retries).toEqual({});
  });

  it("keeps drafts on the device and gives them back on the next launch", async () => {
    const id = store.newChat(agent.id);
    store.setDraft(id, "Dear team,");
    app.leave();
    expect(JSON.parse(app.storage.get("gmail:chat-drafts:copy-a")!)).toEqual({
      [id]: "Dear team,",
    });

    const kept = app.storage;
    store = await launch(kept);
    expect(store.useChats.getState().drafts[id]).toBe("Dear team,");
    expect(chat(id)).toMatchObject({ provider: agent.id, turns: [] });
    expect(store.useChats.getState().activeId).toBe(id);
  });

  it("writes drafts a moment after typing stops", async () => {
    const id = store.newChat(agent.id);
    store.setDraft(id, "Dear");
    expect(app.storage.get("gmail:chat-drafts:copy-a")).toBeUndefined();
    await vi.advanceTimersByTimeAsync(300);
    expect(JSON.parse(app.storage.get("gmail:chat-drafts:copy-a")!)).toEqual({ [id]: "Dear" });
  });

  it("picks a turn in flight up again on the next launch", async () => {
    const { id, request } = await running();
    event({ requestId: request, type: "session", sessionId: "s1" });
    const resumeFrom = { runId: "run-7", after: 42 };
    event({ requestId: request, type: "resumePoint", resumeFrom });
    const turns = chat(id).turns;
    const listing = { ...chat(id), turns: undefined } as unknown as ChatListing;
    const kept = app.storage;
    expect(JSON.parse(kept.get("gmail:chat-open-requests:copy-a")!)).toEqual({ [id]: request });

    vi.resetModules();
    const next = fakeBridge();
    next.answers["chats:list"] = () => ({ chats: [listing], device: { id: "mac", name: "Mac" } });
    next.answers["chats:get"] = () => ({ ...listing, turns });
    core = next;
    app = fakeHost(kept);
    (globalThis as { desktopBridge?: unknown }).desktopBridge = next.bridge;
    (await import("@otter/client/host")).setHost(app.host);
    store = await import("./chat-store.ts");
    store.startChats();
    store.followChats();
    await settle();
    store.followAgents([agent]);
    await settle();
    expect(next.calls("agent:resume")).toEqual([
      {
        owner: "copy-a",
        provider: agent.id,
        requestId: request,
        sessionId: "s1",
        resumeFrom,
        chatId: id,
      },
    ]);
    expect(store.useChats.getState().runs[id].requestId).toBe(request);
  });

  it("shelves and pins chats", async () => {
    const { id, request } = await running();
    event({ requestId: request, type: "done", responseId: null });
    await store.pinChat(id, true);
    expect(chat(id).pinnedAt).toBeTypeOf("number");

    const later = Date.now() + 3_600_000;
    await store.shelveChat(id, { snoozedUntil: later, settledAt: null });
    expect(chat(id)).toMatchObject({ snoozedUntil: later, pinnedAt: null });

    await store.shelveChat(id, { snoozedUntil: null, settledAt: null });
    expect(chat(id).returnedAt).toBe(Date.now());

    await store.pinChat(id, true, 5);
    expect(chat(id)).toMatchObject({ pinnedAt: 5, snoozedUntil: null, settledAt: null });
    await store.pinChat(id, false);
    expect(chat(id).pinnedAt).toBeNull();
  });

  it("places what an agent delivers in its own chat, and notifies of it", async () => {
    core.emit("agent:runStarted", {
      provider: agent.id,
      sessionId: "cron:brief",
      requestId: "r9",
      chat: { title: "Morning brief" },
      deliveredAt: Date.now(),
      delivery: { kind: "automation", name: "Brief" },
    });
    await settle();
    const id = `${agent.id}-cron-brief`;
    expect(chat(id)).toMatchObject({ title: "Morning brief", sessionId: "cron:brief" });
    expect(turn(id, "a-r9").delivered).toEqual({ kind: "automation", name: "Brief" });
    expect(core.calls("agent:resume")).toEqual([
      expect.objectContaining({ provider: agent.id, sessionId: "cron:brief", requestId: "r9" }),
    ]);

    event({ requestId: "r9", type: "text", id: "x", text: "Three things today." });
    event({ requestId: "r9", type: "done", responseId: null });
    expect(turn(id, "a-r9").items).toEqual([
      { kind: "text", id: "x", text: "Three things today." },
    ]);
    expect(core.calls("agent:notifyAsk")).toEqual([
      expect.objectContaining({
        kind: "message",
        chat: id,
        taskName: "Brief",
        body: "Three things today.",
      }),
    ]);
  });

  it("shows a message's reply once, though its run is announced as the agent's own too", async () => {
    const { id, request } = await running();
    event({ requestId: request, type: "session", sessionId: "s1" });
    const again = { provider: agent.id, sessionId: "s1", requestId: `run:${request}` };
    core.emit("agent:runStarted", again);
    const reply = "Done, see [the report](https://example.com/report).";
    event({ requestId: request, type: "delta", text: "Done, see" });
    const messages = [{ role: "assistant" as const, text: reply }];
    event({ requestId: request, type: "transcript", messages });
    event({ requestId: request, type: "transcript", messages });
    event({ requestId: request, type: "done", responseId: null });
    await settle();
    core.emit("agent:runStarted", again);
    await settle();
    expect(chat(id).turns.map((t) => t.id)).toEqual([`u-${request}`, `a-${request}`]);
    expect(turn(id, `a-${request}`).items).toEqual([{ kind: "text", text: reply }]);
    expect(core.calls("agent:resume")).toEqual([]);
  });

  describe("a notice in an agent's main session", () => {
    const DAY = 24 * 60 * 60 * 1000;
    const MAIN = "agent:main:main";
    const legacy = {
      id: "main-chat",
      title: "Reminder: check the tracker",
      provider: agent.id,
      sessionId: MAIN,
      sessionOwned: false,
      lastResponseId: null,
      device: null,
      createdAt: 1,
      tabs: [],
    };
    const old = (from: number) => ({
      id: "a-old",
      role: "assistant" as const,
      text: "Checked.",
      startedAt: from,
      finishedAt: from,
    });
    const relaunch = async (chats: object[], from: number) => {
      store = await launch(undefined, ({ answers }) => {
        answers["chats:list"] = () => ({ chats, device: { id: "mac", name: "Mac" } });
        answers["chats:get"] = ({ id }) => ({
          ...chats.find((c) => (c as { id: string }).id === id),
          turns: [old(from)],
        });
      });
    };
    const deliver = async (requestId: string, delivery: object, sessionId = MAIN) => {
      core.emit("agent:runStarted", {
        provider: agent.id,
        sessionId,
        requestId,
        deliveredAt: Date.now(),
        delivery,
      });
      await settle();
      event({ requestId, type: "text", id: requestId, text: "Automation paused." });
      event({ requestId, type: "done", responseId: null });
      await settle();
    };
    const quiet = { kind: "message", quiet: true };
    const shelfOf = async (id: string) => {
      const { chatShelf } = await import("./chat-shelves.ts");
      return chatShelf(chat(id), {
        working: false,
        needsYou: false,
        now: Date.now(),
        autoSettleDays: 7,
      });
    };

    it("notifies and shows, and leaves the chat settled and read however often it comes", async () => {
      const from = Date.now() - DAY;
      await relaunch([{ ...legacy, updatedAt: from, settledAt: from }], from);
      await deliver("n1", quiet);
      await deliver("n2", quiet);
      expect(chat("main-chat").settledAt).toBe(from);
      expect(store.useChats.getState().unseen.size).toBe(0);
      expect(chat("main-chat").turns.map((t) => t.id)).toEqual(["a-old", "a-n1", "a-n2"]);
      expect(core.calls("agent:notifyAsk")).toMatchObject([
        { kind: "message", chat: "main-chat", body: "Automation paused." },
        { kind: "message", chat: "main-chat", body: "Automation paused." },
      ]);

      await deliver("d1", { kind: "message", from: "Rowan" });
      expect(await shelfOf("main-chat")).toBe("active");
      expect([...store.useChats.getState().unseen]).toEqual(["main-chat"]);
    });

    it("leaves one that settled on its own there, one kept from before chats had a place included", async () => {
      const from = Date.now() - 8 * DAY;
      await relaunch([{ ...legacy, updatedAt: from }], from);
      expect(await shelfOf("main-chat")).toBe("settled");
      await deliver("n1", quiet);
      expect(await shelfOf("main-chat")).toBe("settled");
    });

    it("leaves a snoozed one asleep", async () => {
      const from = Date.now() - DAY;
      const until = Date.now() + DAY;
      await relaunch([{ ...legacy, updatedAt: from, snoozedUntil: until }], from);
      await deliver("n1", quiet);
      expect(chat("main-chat").snoozedUntil).toBe(until);
    });

    it("starts a settled chat when there was none", async () => {
      core.emit("agent:runStarted", {
        provider: agent.id,
        sessionId: MAIN,
        requestId: "n1",
        chat: { title: "Main chat" },
        deliveredAt: Date.now(),
        delivery: quiet,
      });
      await settle();
      event({ requestId: "n1", type: "text", id: "x", text: "Automation paused." });
      event({ requestId: "n1", type: "done", responseId: null });
      const id = deliveredChatId(agent.id, MAIN);
      expect(chat(id).title).toBe("Main chat");
      expect(await shelfOf(id)).toBe("settled");
      expect(store.useChats.getState().unseen.size).toBe(0);
    });

    it("finds the chat under its own name, not an old reminder's, where it was", async () => {
      const from = Date.now() - 8 * DAY;
      await relaunch([{ ...legacy, updatedAt: from }], from);
      core.emit("agent:sessionRead", {
        provider: agent.id,
        sessionId: MAIN,
        cursor: "t:1",
        title: "Main chat",
      });
      await deliver("n1", quiet);
      expect(chat("main-chat").title).toBe("Main chat");
      expect(await shelfOf("main-chat")).toBe("settled");
      expect(core.calls("agent:notifyAsk")).toMatchObject([
        { title: "Main chat", chatTitle: "Main chat" },
      ]);
    });
  });

  it("drops a run of the agent's own that said nothing", async () => {
    core.emit("agent:runStarted", {
      provider: agent.id,
      sessionId: "quiet",
      requestId: "r0",
      chat: { title: "Quiet" },
    });
    await settle();
    const id = `${agent.id}-quiet`;
    event({ requestId: "r0", type: "done", responseId: null });
    expect(chat(id).turns).toEqual([]);
    expect(store.useChats.getState().runs[id]).toBeUndefined();
  });

  it("saves an accepted message immediately, then debounces only the changed turns", async () => {
    const { id, request } = await running();
    expect(core.calls("chats:save")).toHaveLength(1);
    expect(core.calls("chats:save")[0]).toMatchObject({
      chat: { id },
      owner: "copy-a",
      settled: false,
      turns: [{ id: `u-${request}`, text: "Hello there" }, { id: `a-${request}` }],
    });
    event({ requestId: request, type: "done", responseId: null });
    await vi.advanceTimersByTimeAsync(1499);
    expect(core.calls("chats:save")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    const [, save] = core.calls("chats:save");
    expect(save.chat.id).toBe(id);
    expect(save.turnIds).toEqual([`u-${request}`, `a-${request}`]);
    expect(save.turns).toMatchObject([{ id: `a-${request}` }]);
    expect(save.removed).toEqual([]);
    expect(save.settled).toBe(true);
  });

  it("tells core which turns it took out, and only those", async () => {
    const { id, request } = await running();
    event({ requestId: request, type: "done", responseId: null });
    await vi.advanceTimersByTimeAsync(1500);
    store.useChats.setState((s) => ({
      conversations: s.conversations.map((c) =>
        c.id === id ? { ...c, turns: c.turns.filter((t) => t.id !== `a-${request}`) } : c,
      ),
    }));
    await vi.advanceTimersByTimeAsync(1500);
    const save = core.calls("chats:save").at(-1);
    expect(save.turnIds).toEqual([`u-${request}`]);
    expect(save.removed).toEqual([`a-${request}`]);
  });

  it("saves drafts and chats at once when asked to, as before restarting into an update", async () => {
    const { id, request } = await running();
    core.invoke.mockClear();
    store.setDraft(id, "And then");
    event({ requestId: request, type: "done", responseId: null });
    await settle();
    expect(core.calls("chats:save")).toEqual([]);

    await store.flushChats();
    expect(core.calls("chats:save").map((save) => save.chat.id)).toEqual([id]);
    expect(JSON.parse(app.storage.get("gmail:chat-drafts:copy-a")!)).toEqual({ [id]: "And then" });
  });

  it("writes the newest edit after the pending save, including while flushing for an update", async () => {
    const { id, request } = await running();
    core.invoke.mockClear();
    event({ requestId: request, type: "done", responseId: null });
    const first = saveGate();
    let overlap = false;
    let writing = false;
    core.answers["chats:save"] = async () => {
      if (writing) overlap = true;
      writing = true;
      await first.promise;
      writing = false;
    };
    await vi.advanceTimersByTimeAsync(1500);
    expect(core.calls("chats:save")).toHaveLength(1);
    const flushing = store.flushChats();
    store.useChats.setState((s) => ({
      conversations: s.conversations.map((c) => (c.id === id ? { ...c, title: "First edit" } : c)),
    }));
    await vi.advanceTimersByTimeAsync(1500);
    expect(core.calls("chats:save")).toHaveLength(1);
    store.useChats.setState((s) => ({
      conversations: s.conversations.map((c) => (c.id === id ? { ...c, title: "Saved last" } : c)),
    }));
    first.resolve();
    await flushing;
    expect(overlap).toBe(false);
    expect(core.calls("chats:save").at(-1).chat.title).toBe("Saved last");
    expect(core.calls("chats:save").at(-1).turns).toEqual([]);
  });

  it("discards queued follow-ups without starting another run when deleting a busy chat", async () => {
    const { id, request } = await running();
    send(id, "Never send this");
    expect(store.useChats.getState().queue).toHaveLength(1);
    store.deleteConversation(id, agent.id);
    await settle();
    expect(core.calls("agent:cancel")).toEqual([
      { owner: "copy-a", provider: agent.id, requestId: request },
    ]);
    expect(core.calls("agent:send")).toHaveLength(1);
    expect(store.useChats.getState().runs[id]).toBeUndefined();
    expect(store.useChats.getState().queue).toHaveLength(0);
    event({ requestId: request, type: "done", responseId: null });
    expect(core.calls("agent:send")).toHaveLength(1);
  });

  it("deletes only after a pending save, so that edit cannot recreate the chat", async () => {
    const { id, request } = await running();
    core.invoke.mockClear();
    event({ requestId: request, type: "done", responseId: null });
    const first = saveGate();
    core.answers["chats:save"] = () => first.promise;
    await vi.advanceTimersByTimeAsync(1500);
    store.deleteConversation(id, agent.id);
    expect(core.calls("chats:delete")).toEqual([]);
    first.resolve();
    await settle();
    expect(core.calls("chats:delete")).toEqual([{ id, owner: "copy-a" }]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(core.calls("chats:save")).toHaveLength(1);
  });

  it("does not resume a waiting delete under the next owner when interrupting its pending save", async () => {
    const saving = saveGate();
    core.answers["chats:save"] = () => saving.promise;
    const { id } = await running();
    store.deleteConversation(id, agent.id);
    await settle();
    core.emit("otter:state", account("b", "copy-b"));
    saving.resolve();
    await settle();
    expect(core.calls("chats:delete")).toEqual([]);
    expect(app.notices).toEqual([]);
  });

  it("fails to flush a chat it couldn't save, and saves it again on the next flush", async () => {
    const { id, request } = await running();
    core.invoke.mockClear();
    event({ requestId: request, type: "done", responseId: null });
    core.answers["chats:save"] = () => {
      throw new Error("disk full");
    };
    await expect(store.flushChats()).rejects.toThrow();

    delete core.answers["chats:save"];
    await store.flushChats();
    expect(core.calls("chats:save").map((save) => save.chat.id)).toEqual([id, id]);
  });
});

describe("the chat store, as the phone uses it", () => {
  it("names a chat by its first message, cut to fit", async () => {
    const { id } = await running(
      "Where do things stand with the budget for the fourth quarter of this year?",
    );
    expect(chat(id).title).toHaveLength(57);
    expect(chat(id).title.endsWith("…")).toBe(true);
    expect(store.clampTitle("  ")).toBe("New chat");
  });

  it("doesn't mark a chat unread when its turn ends while it's on screen", async () => {
    const { id, request } = await running();
    store.watchChat(id);
    event({ requestId: request, type: "done", responseId: null });
    expect(store.useChats.getState().unseen.has(id)).toBe(false);
  });

  it("marks chats read and unread", async () => {
    const { id, request } = await running();
    event({ requestId: request, type: "done", responseId: null });
    store.markChatsSeen([id]);
    expect(store.useChats.getState().unseen.has(id)).toBe(false);
    store.markChatUnseen(id);
    expect(store.useChats.getState().unseen.has(id)).toBe(true);
  });

  it("keeps a steer's reply going until the run ends, and answers after it in its own turn", async () => {
    const { id, request } = await running("Start");
    event({ requestId: request, type: "delta", text: "First part." });
    send(id, "Also this", "steer");
    await settle();
    const turns = chat(id).turns;
    expect(turns.map((t) => t.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(turns[2].intent).toBe("steer");
    expect(turns[1].finishedAt).toBeUndefined();

    event({ requestId: request, type: "delta", text: "Second part." });
    event({ requestId: request, type: "done", responseId: null });
    const after = chat(id).turns;
    expect(after[1].items).toEqual([{ kind: "text", text: "First part." }]);
    expect(after[3].items).toEqual([{ kind: "text", text: "Second part." }]);
    expect(after.every((t) => t.role === "user" || t.finishedAt)).toBe(true);
  });

  it("ends a step whose result never came with its turn", async () => {
    const { id, request } = await running();
    event({
      requestId: request,
      type: "tool",
      id: "s1",
      step: { kind: "search", title: "Searched" },
    });
    event({ requestId: request, type: "tool", id: "s2", step: { kind: "read", title: "Read" } });
    event({ requestId: request, type: "toolResult", id: "s1", output: "4 threads" });
    event({ requestId: request, type: "done", responseId: null });
    expect(turn(id, `a-${request}`).items).toEqual([
      { kind: "step", id: "s1", step: { kind: "search", title: "Searched" }, output: "4 threads" },
      { kind: "step", id: "s2", step: { kind: "read", title: "Read" }, output: "" },
    ]);
  });

  it("pairs a result with its step: by id, else the last still running, never a compaction", async () => {
    const { id, request } = await running();
    const step = (title: string, stepId?: string, compaction?: true) =>
      event({
        requestId: request,
        type: "tool",
        id: stepId,
        step: { kind: "tool", title, ...(compaction && { compaction }) },
      });
    const result = (output: string, stepId?: string) =>
      event({ requestId: request, type: "toolResult", id: stepId, output });
    const outputs = () =>
      turn(id, `a-${request}`).items!.map((item) => item.kind === "step" && item.output);

    step("Named", "s1");
    step("Unnamed");
    step("Compacting", undefined, true);
    result("for the unnamed", "s2");
    expect(outputs()).toEqual([undefined, "for the unnamed", undefined]);
    result("for the last running");
    expect(outputs()).toEqual(["for the last running", "for the unnamed", undefined]);
    result("fuller", "s1");
    expect(outputs()).toEqual(["fuller", "for the unnamed", undefined]);
    result("nobody's", "s9");
    expect(outputs()).toEqual(["fuller", "for the unnamed", undefined]);
  });

  it("finishes a step in the reply it started in, after a steer", async () => {
    const { id, request } = await running();
    event({ requestId: request, type: "tool", id: "s1", step: { kind: "read", title: "Read" } });
    event({ requestId: request, type: "tool", step: { kind: "search", title: "Search" } });
    send(id, "Also this", "steer");
    await settle();
    event({ requestId: request, type: "tool", step: { kind: "read", title: "Later" } });
    const outputs = (at: number) =>
      chat(id).turns[at].items!.map((item) => item.kind === "step" && item.output);

    event({ requestId: request, type: "toolResult", id: "s1", output: "named" });
    expect([outputs(1), outputs(3)]).toEqual([["named", undefined], [undefined]]);
    event({ requestId: request, type: "toolResult", output: "here first" });
    expect([outputs(1), outputs(3)]).toEqual([["named", undefined], ["here first"]]);
    event({ requestId: request, type: "toolResult", output: "then before" });
    expect([outputs(1), outputs(3)]).toEqual([["named", "then before"], ["here first"]]);
  });

  it("continues the text it names, or the last item, and replaces one said over", async () => {
    const { id, request } = await running();
    const texts = () =>
      turn(id, `a-${request}`).items!.map((item) => (item.kind === "text" ? item.text : "-"));
    event({ requestId: request, type: "delta", id: "m1", text: "One" });
    event({ requestId: request, type: "delta", id: "m2", text: "Two" });
    event({ requestId: request, type: "delta", id: "m1", text: " more" });
    expect(texts()).toEqual(["One more", "Two"]);
    event({ requestId: request, type: "delta", text: "!" });
    expect(texts()).toEqual(["One more", "Two!"]);
    event({ requestId: request, type: "text", id: "m1", text: "First" });
    event({ requestId: request, type: "text", id: "m3", text: "Third" });
    expect(texts()).toEqual(["First", "Two!", "Third"]);
  });

  it("lists what a run visited, made and linked, closed until clicked", async () => {
    const { id, request } = await running();
    event({
      requestId: request,
      type: "tool",
      step: { kind: "web", title: "Read", detail: " https://www.example.test/a " },
    });
    event({
      requestId: request,
      type: "tool",
      step: { kind: "web", title: "Searched", detail: "otters" },
    });
    event({
      requestId: request,
      type: "change",
      change: {
        action: "created",
        title: "Re: Lunch",
        target: { kind: "draft", accountId: "acc", id: "d1" },
      },
    });
    event({
      requestId: request,
      type: "tool",
      step: { kind: "edit", title: "Edited", detail: "/tmp/a.ts\n/tmp/b.ts" },
    });
    event({ requestId: request, type: "delta", text: "See [the report](/tmp/report.pdf)." });
    expect(chat(id).tabs).toHaveLength(2);
    event({ requestId: request, type: "done", responseId: "r1" });
    expect(chat(id).tabs.map(({ title, ref, made }) => ({ title, ref, made }))).toEqual([
      {
        title: "example.test",
        ref: { kind: "page", url: "https://www.example.test/a" },
        made: undefined,
      },
      { title: "Re: Lunch", ref: { kind: "draft", accountId: "acc", id: "d1" }, made: true },
      { title: "a.ts", ref: { kind: "file", href: "/tmp/a.ts" }, made: true },
      { title: "b.ts", ref: { kind: "file", href: "/tmp/b.ts" }, made: true },
      { title: "the report", ref: { kind: "file", href: "/tmp/report.pdf" }, made: true },
    ]);
    expect(chat(id).tabs.every((tab) => tab.closedAt)).toBe(true);
    expect(turn(id, `a-${request}`).changes).toHaveLength(1);
    expect(chat(id).lastResponseId).toBe("r1");
  });

  it("offers no retry for a failure sending again can't fix, and drops a session that's gone", async () => {
    const { id, request } = await running();
    event({ requestId: request, type: "session", sessionId: "s1" });
    event({ requestId: request, type: "error", message: "unauthorized" });
    expect(store.useChats.getState().retries).toEqual({});
    expect(chat(id).sessionId).toBe("s1");

    send(id, "Again");
    await settle();
    const again = store.useChats.getState().runs[id].requestId;
    event({ requestId: again, type: "error", message: "session_not_found" });
    expect(chat(id).sessionId).toBeNull();
    expect(Object.keys(store.useChats.getState().retries)).toEqual([`a-${again}`]);
    expect(store.useChats.getState().unseen.has(id)).toBe(true);
  });

  it("sends a steer the agent didn't get to first, once its run ends", async () => {
    const { id, request } = await running();
    send(id, "queued before");
    event({ requestId: request, type: "steerReturned", text: "never reached" });
    expect(store.useChats.getState().queue.map((m) => m.input)).toEqual([
      "never reached",
      "queued before",
    ]);
    event({ requestId: request, type: "done", responseId: null });
    await settle();
    expect(core.calls("agent:send").at(-1).input).toBe("never reached");
    expect(chat(id).turns).toHaveLength(4);
  });

  it("ignores events of a run it doesn't follow, but takes a late title", async () => {
    const { id, request } = await running();
    event({ requestId: request, type: "done", responseId: null });
    const before = chat(id);
    event({ requestId: request, type: "delta", text: "late" });
    event({ requestId: "other", type: "done", responseId: null });
    expect(chat(id)).toBe(before);
    event({ requestId: request, type: "title", title: "A better name" });
    expect(chat(id).title).toBe("A better name");
  });

  it("holds a queued message being edited when the run ends", async () => {
    const { id, request } = await running();
    send(id, "first");
    store.editQueued(store.useChats.getState().queue[0].id);
    event({ requestId: request, type: "done", responseId: null });
    await settle();
    expect(store.useChats.getState().queue.map((m) => m.question)).toEqual(["first"]);
    expect(core.calls("agent:send")).toHaveLength(1);
  });

  it("keeps what was said in a call after the run's record replaces what streamed", async () => {
    const { id, request } = await running();
    store.hearSpoken(id, "user", "Still there?", true);
    event({
      requestId: request,
      type: "transcript",
      messages: [{ role: "assistant", text: "Hello." }],
    });
    const turns = chat(id).turns;
    expect(turns.map((t) => t.role)).toEqual(["user", "assistant", "user"]);
    expect(turns[1].items).toEqual([{ kind: "text", text: "Hello." }]);
    expect(turns[2]).toMatchObject({ spoken: true, text: "Still there?" });
  });

  it("keeps the mail a queued message was about when it's edited", async () => {
    const { id } = await running();
    store.sendMessage(
      {
        id: "q1",
        convoId: id,
        provider: agent.id,
        question: "first",
        input: 'first\n\n— context from Otter Mail —\n• [me@example.com] "Dinner" (threadId t1)',
        title: "first",
        context: { subjects: ["Dinner"], count: 1, kind: "mail" },
      },
      "queue",
    );
    store.editQueued("q1");
    store.updateQueued("q1", "first, reworded");
    const [queued] = store.useChats.getState().queue;
    expect(queued.input.startsWith("first, reworded\n\n— context from Otter Mail —")).toBe(true);
    expect(queued.input).toContain("threadId t1");
    expect(queued.context?.subjects).toEqual(["Dinner"]);
  });

  it("holds what the agent asks until it's answered elsewhere or the run ends", async () => {
    const { id, request } = await running();
    event({
      requestId: request,
      type: "approval",
      approval: { id: "ap", kind: "command", title: "rm -rf build", choices: ["once", "deny"] },
    });
    event({
      requestId: request,
      type: "question",
      question: { id: "q", expiresAt: Date.now() + 60_000, questions: [] },
    });
    const { chatsWaitingOnYou } = await import("./chat-list.ts");
    const waiting = () => chatsWaitingOnYou(store.useChats.getState());
    expect(waiting()).toEqual(new Set([id]));
    event({ requestId: request, type: "approvalResolved", approvalId: "ap" });
    expect(store.useChats.getState().approvals).toEqual([]);
    event({ requestId: request, type: "done", responseId: null });
    expect(store.useChats.getState().questions).toEqual([]);
    expect(waiting()).toEqual(new Set());
  });

  it("leaves a turn it lost track of open, to pick up again", async () => {
    const { id, request } = await running();
    event({ requestId: request, type: "delta", text: "So far" });
    event({ requestId: request, type: "error", message: "detached" });
    const reply = turn(id, `a-${request}`);
    expect(reply.finishedAt).toBeUndefined();
    expect(reply.error).toBeUndefined();
    expect(store.useChats.getState().runs[id]).toBeUndefined();
    expect(chat(id).openRequest).toBe(request);
  });

  it("keeps a turn that handed off open, and shows the reply its subagents bring", async () => {
    const { id, request } = await running();
    const runs = () => store.useChats.getState().runs;
    event({ requestId: request, type: "delta", text: "On it." });
    event({ requestId: request, type: "waiting", subagents: ["Research pricing"] });
    expect(runs()[id].waiting).toEqual(["Research pricing"]);
    expect(turn(id, `a-${request}`).finishedAt).toBeUndefined();
    expect(chat(id).openRequest).toBe(request);
    expect(store.useChats.getState().unseen.size).toBe(0);

    event({ requestId: request, type: "waiting", subagents: null });
    expect(runs()[id].waiting).toBeUndefined();
    event({ requestId: request, type: "delta", text: " Alfama is the cheapest." });
    event({ requestId: request, type: "done", responseId: null });
    expect(chat(id).turns).toHaveLength(2);
    expect(turn(id, `a-${request}`).items).toEqual([
      { kind: "text", text: "On it. Alfama is the cheapest." },
    ]);
    expect(turn(id, `a-${request}`).finishedAt).toBeTypeOf("number");
    expect(runs()[id]).toBeUndefined();
    expect(chat(id).openRequest).toBeNull();
  });

  it("stops a waiting turn", async () => {
    const { id, request } = await running();
    event({ requestId: request, type: "waiting", subagents: [] });
    store.stopRun(id);
    event({ requestId: request, type: "error", message: "cancelled" });
    expect(turn(id, `a-${request}`).error).toBe("Stopped.");
    expect(turn(id, `a-${request}`).finishedAt).toBeTypeOf("number");
    expect(store.useChats.getState().runs[id]).toBeUndefined();
    expect(chat(id).openRequest).toBeNull();
  });

  it("leaves a waiting turn it lost track of open, to pick up again", async () => {
    const { id, request } = await running();
    event({ requestId: request, type: "waiting", subagents: [null] });
    event({ requestId: request, type: "error", message: "detached" });
    const reply = turn(id, `a-${request}`);
    expect(reply.finishedAt).toBeUndefined();
    expect(reply.error).toBeUndefined();
    expect(chat(id).openRequest).toBe(request);
  });

  it("holds a chat's messages while its gateway agent is off, and sends them once it's on", async () => {
    const gateway = {
      ...agent,
      id: "gw",
      kind: "openclaw",
      models: [{ slug: "main", name: "Main" }],
    } satisfies ProviderSnapshot;
    const off = { ...gateway, settings: { ...gateway.settings, disabledAgents: ["main"] } };
    store.followAgents([gateway]);
    const id = store.newChat(gateway.id);
    const say = (text: string) =>
      store.sendMessage(
        { id: text, convoId: id, provider: gateway.id, question: text, input: text, title: text },
        "queue",
      );
    say("First");
    const request = store.useChats.getState().runs[id].requestId;
    event({ requestId: request, type: "session", sessionId: "agent:main:otter-mail:s" });
    say("Queued");
    store.followAgents([off]);
    event({ requestId: request, type: "done", responseId: null });
    await settle();
    expect(store.useChats.getState().runs[id]).toBeUndefined();
    say("While off");
    expect(store.useChats.getState().queue.map((m) => m.question)).toEqual(["Queued", "While off"]);
    expect(core.calls("agent:send").map((p) => p.input)).toEqual(["First"]);

    store.followAgents([gateway]);
    expect(core.calls("agent:send").map((p) => p.input)).toEqual(["First", "Queued"]);
    expect(store.useChats.getState().queue.map((m) => m.question)).toEqual(["While off"]);
  });

  describe("reconnecting a chat whose gateway was removed", () => {
    const gateway = {
      ...agent,
      id: "gw",
      kind: "openclaw",
      models: [{ slug: "research", name: "Research" }],
    } satisfies ProviderSnapshot;
    /** A chat with the removed gateway's session, its turn over. */
    async function orphan(sessionId = "agent:research:otter-mail:existing") {
      const { id, request } = await running("Keep this history");
      event({ requestId: request, type: "session", sessionId });
      event({ requestId: request, type: "done", responseId: null });
      store.followAgents([gateway]);
      return id;
    }
    const s = () => store.useChats.getState();

    it("moves it onto the gateway added again, keeping it and its session", async () => {
      core.answers["agent:sessionMessages"] = () => [{ role: "user", text: "Keep this history" }];
      const id = await orphan();
      const before = chat(id);
      expect(store.canReconnect(s(), before, [gateway])).toBe(true);
      vi.advanceTimersByTime(1000);
      const reconnect = store.reconnectChat(id, gateway);
      await settle();
      await reconnect;
      expect(core.calls("agent:sessionMessages")).toEqual([
        { owner: "copy-a", provider: "gw", sessionId: "agent:research:otter-mail:existing" },
      ]);
      const after = chat(id);
      expect(after).toMatchObject({
        provider: "gw",
        title: before.title,
        sessionId: before.sessionId,
        sessionOwned: true,
        turns: before.turns,
      });
      expect(after.updatedAt).toBeGreaterThan(before.updatedAt);
      expect(store.canReconnect(s(), after, [gateway])).toBe(false);
    });

    it("only moves a chat whose OpenClaw gateway is gone, onto a gateway with its agent on and its session", async () => {
      const id = await orphan();
      const hermes = { ...agent, id: "brokk" };
      await expect(store.reconnectChat(id, hermes)).rejects.toThrow("OpenClaw gateway");
      const off = { ...gateway, settings: { ...gateway.settings, disabledAgents: ["research"] } };
      await expect(store.reconnectChat(id, off)).rejects.toThrow("turned off");
      core.answers["agent:sessionMessages"] = () => [];
      await expect(store.reconnectChat(id, gateway)).rejects.toThrow("wasn't found");
      expect(chat(id).provider).toBe(agent.id);

      expect(store.canReconnect(s(), chat(id), [gateway, agent])).toBe(false);
      const hermesChat = await orphan("hermes-session");
      expect(store.canReconnect(s(), chat(hermesChat), [gateway])).toBe(false);
    });
  });

  it("takes the run as the agent recorded it over what streamed, keeping the message's skill", async () => {
    const id = store.newChat(agent.id);
    store.sendMessage(
      {
        id: "m1",
        convoId: id,
        provider: agent.id,
        question: "Do it",
        input: "Do it",
        title: "Do it",
        skill: { name: "plan", description: "", category: null },
      },
      "queue",
    );
    await settle();
    const request = store.useChats.getState().runs[id].requestId;
    event({ requestId: request, type: "delta", text: "partial" });
    event({
      requestId: request,
      type: "transcript",
      messages: [
        {
          role: "assistant",
          text: "Whole answer",
          toolCalls: [{ kind: "command", title: "Ran tests" }],
        },
        { role: "tool", text: "ok" },
      ],
    });
    const turns = chat(id).turns;
    expect(turns.map((t) => t.id)).toEqual([`u-${request}`, `a-${request}`]);
    expect(turns[0].skill).toBe("plan");
    expect(turns[1].items).toEqual([
      { kind: "text", text: "Whole answer" },
      { kind: "step", step: { kind: "command", title: "Ran tests" }, output: "ok" },
    ]);
  });

  it("makes what's said in a call turns of their own, after the run's reply", async () => {
    const { id, request } = await running();
    event({ requestId: request, type: "delta", text: "Working on it." });
    store.hearSpoken(id, "user", "How's it", false);
    store.hearSpoken(id, "user", " going?", false);
    expect(chat(id).turns.at(-1)?.text).toBe("How's it going?");
    store.hearSpoken(id, "user", " How's it going? ", true);
    store.hearSpoken(id, "assistant", "Still on it.", true);
    expect(store.runReplyIds(chat(id).turns)).toEqual(new Set([`a-${request}`]));
    event({ requestId: request, type: "delta", text: " Done." });
    event({ requestId: request, type: "done", responseId: null });
    const turns = chat(id).turns;
    expect(turns.map((t) => t.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(turns[1].items).toEqual([{ kind: "text", text: "Working on it. Done." }]);
    expect(turns[2]).toMatchObject({ spoken: true, text: "How's it going?" });
    expect(turns[2].finishedAt).toBeTypeOf("number");
    expect(turns[3]).toMatchObject({
      spoken: true,
      items: [{ kind: "text", text: "Still on it." }],
    });
  });

  it("finishes what was being said when a call ends", () => {
    const id = store.newChat(agent.id);
    store.hearSpoken(id, "user", "So any", false);
    store.endSpoken(id);
    store.hearSpoken(id, "user", "Next call", false);
    const said = chat(id).turns;
    expect(said.map((t) => t.text)).toEqual(["So any", "Next call"]);
    expect(said[0].finishedAt).toBeTypeOf("number");
  });

  describe("a derived chat whose original syncs", () => {
    const original = (sessionId: string): ChatListing => ({
      id: "original",
      title: "Original",
      provider: agent.id,
      sessionId,
      sessionOwned: true,
      lastResponseId: null,
      device: null,
      createdAt: 1,
      updatedAt: 1,
      tabs: [],
    });

    function derive(sessionId: string, requestId: string) {
      core.emit("agent:runStarted", {
        provider: agent.id,
        sessionId,
        requestId,
        chat: { title: "Delivered" },
      });
      return deliveredChatId(agent.id, sessionId);
    }

    function sync(listings: ChatListing[], turns: Record<string, unknown[]> = {}) {
      core.answers["chats:list"] = () => ({ chats: listings, device: { id: "mac", name: "Mac" } });
      core.answers["chats:get"] = ({ id }) => {
        const listing = listings.find((l) => l.id === id);
        return listing ? { ...listing, turns: turns[id] ?? [] } : null;
      };
      core.emit("chats:changed", { ids: [] });
      return vi.advanceTimersByTimeAsync(200);
    }

    /** Core moves the derived chat into the original, with these turns. */
    function adopts(turns: unknown[]) {
      core.answers["chats:adopt"] = ({ into }) => ({ ...original("s"), id: into, turns });
    }

    it("stays while its run goes on, and gives way once it ends", async () => {
      adopts([]);
      const id = derive("s-run", "r1");
      await settle();
      expect(store.useChats.getState().runs[id]).toBeDefined();

      await sync([original("s-run")]);
      expect(chat(id)).toBeDefined();
      expect(core.calls("chats:adopt")).toEqual([]);

      event({ requestId: "r1", type: "done", responseId: null });
      await vi.advanceTimersByTimeAsync(200);
      expect(core.calls("chats:adopt")).toEqual([{ from: id, into: "original", owner: "copy-a" }]);
      expect(chat(id)).toBeUndefined();
      expect(store.useChats.getState().replacedIds[id]).toBe("original");
      expect(core.calls("chats:delete")).toEqual([]);
    });

    it("keeps a draft, then has core move it into the original once saved", async () => {
      const id = derive("s-sent", "r1");
      await settle();
      event({ requestId: "r1", type: "text", id: "x", text: "Done." });
      event({ requestId: "r1", type: "done", responseId: null });
      send(id, "Follow up");
      await settle();
      const request = store.useChats.getState().runs[id].requestId;
      event({ requestId: request, type: "done", responseId: null });
      store.setDraft(id, "And then");
      const derived = { ...chat(id), turns: undefined } as unknown as ChatListing;
      const kept = chat(id).turns;
      const synced = { id: "u-web", role: "user", text: "From the web" };
      adopts([synced, ...kept]);

      await sync([original("s-sent"), derived], { [id]: kept, original: [] });
      expect(chat(id)).toBeDefined();
      expect(core.calls("chats:adopt")).toEqual([]);
      await store.loadChat("original");

      store.setDraft(id, "");
      await vi.advanceTimersByTimeAsync(200);
      expect(chat(id)).toBeUndefined();
      const saved = core.invoke.mock.calls.findIndex(
        ([channel, params]) => channel === "chats:save" && (params as any).chat.id === id,
      );
      const adopted = core.invoke.mock.calls.findIndex(([channel]) => channel === "chats:adopt");
      expect(saved).toBeGreaterThan(-1);
      expect(adopted).toBeGreaterThan(saved);
      // What core had on the original by then (another device's turn) comes along.
      expect(chat("original").turns.map((t) => t.id)).toEqual(["u-web", ...kept.map((t) => t.id)]);
      expect(core.calls("chats:delete")).toEqual([]);
    });

    it("hands an agent's own delivery, with nothing said in it, to core too", async () => {
      const id = derive("s-delivery", "run:d1");
      await settle();
      event({ requestId: "run:d1", type: "text", id: "x", text: "Your digest" });
      event({ requestId: "run:d1", type: "done", responseId: null });
      await vi.advanceTimersByTimeAsync(1500);
      const derived = { ...chat(id), turns: undefined } as unknown as ChatListing;
      adopts(chat(id).turns);

      await sync([original("s-delivery"), derived], { [id]: chat(id).turns });
      expect(core.calls("chats:adopt")).toEqual([{ from: id, into: "original", owner: "copy-a" }]);
      expect(chat(id)).toBeUndefined();
    });

    it("stays, with nothing changed, while core can't move it, and tries again", async () => {
      // Vitest fails the run on an unhandled rejection.
      const id = derive("s-fail", "r1");
      await settle();
      event({ requestId: "r1", type: "done", responseId: null });
      await vi.advanceTimersByTimeAsync(1500);
      const derived = { ...chat(id), turns: undefined } as unknown as ChatListing;
      core.answers["chats:adopt"] = () => {
        throw new Error("offline");
      };
      await sync([original("s-fail"), derived], { [id]: chat(id).turns });
      expect(core.calls("chats:adopt")).toHaveLength(1);
      expect(chat(id)).toBeDefined();

      await sync([original("s-fail"), derived], { [id]: chat(id).turns });
      expect(core.calls("chats:adopt")).toHaveLength(2);
      expect(chat(id)).toBeDefined();
      expect(store.useChats.getState().replacedIds[id]).toBeUndefined();

      adopts([]);
      await sync([original("s-fail"), derived], { [id]: chat(id).turns });
      expect(chat(id)).toBeUndefined();
      expect(core.calls("chats:delete")).toEqual([]);
    });
  });

  it("gives a delivered chat the id every device gives it", () => {
    expect(deliveredChatId("6f2c1d", "agent:main:otter-mail:x")).toBe(
      "6f2c1d-agent-main-otter-mail-x",
    );
  });

  it("keeps apart the chats of an agent whose name is long, in the 64 characters an id has", () => {
    const provider = "6f2c1d0e-0000-4000-8000-000000000001";
    const ids = [
      "agent:lighthousekeeper:otter-mail:4146d259-6f09-43bf-a050-72bd823d62ae",
      "agent:lighthousekeeper:otter-mail:9a6a5bbc-74fb-47d2-8c11-0d5f6a7b8c9d",
    ].map((session) => deliveredChatId(provider, session));
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) {
      expect(id).toMatch(/^[a-zA-Z0-9_-]{64}$/);
      expect(id.startsWith(`${provider}-`)).toBe(true);
    }
  });
});

it("reports a failed remote rename while keeping the local name", async () => {
  const { id, request } = await running();
  event({ type: "session", requestId: request, sessionId: "session-1" });
  core.answers["agent:retitle"] = () => Promise.reject(new Error("PATCH blocked"));
  await store.renameChat(id, "Trip", true);
  await settle();
  expect(store.useChats.getState().conversations.find((c) => c.id === id)?.title).toBe("Trip");
  expect(app.notices.at(-1)).toMatchObject({ tone: "error", body: "PATCH blocked" });
});
