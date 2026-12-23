import * as Context from "effect/Context";
import { DeviceInfo } from "@otter/runtime/services";
import { answering } from "@otter/runtime/testing";
import * as Effect from "effect/Effect";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import type { ChatRecord } from "@otter/contracts/agent-sync";
import type { ChatSave, ChatTurn } from "@otter/contracts/chats";

const kept = vi.hoisted(() => ({
  entries: new Map<string, unknown>(),
  listings: [] as string[],
  turns: [] as unknown[],
  mutate: vi.fn(async (_ops: unknown[], _delay: number) => {}),
}));

const run = Effect.runPromiseWith(
  Context.make(DeviceInfo, {
    kind: "desktop",
    appVersion: "test",
    deviceName: "Mac",
    offlineDownloads: true,
    relaySession: "bearer",
    relayUrl: "https://relay.test",
    log: vi.fn(),
    broadcast: vi.fn(),
    onResume: () => () => {},
  }),
);
vi.mock("@otter/runtime/account-copy", () => ({
  AccountChanged: class extends Error {},
  activeAccountDataId: () => "copy",
  captureAccount: () => () => true,
}));
vi.mock("@otter/runtime/identity/otter-account", () => ({ getOtterUser: () => ({ id: "u" }) }));
vi.mock("@otter/runtime/identity/account-sync", () => ({
  CHATS_CHANGED: "chats:changed",
  accountDb: Effect.succeed((sql: TemplateStringsArray) =>
    Effect.sync(() =>
      sql.join("").includes("AS last")
        ? kept.listings.map((value) => ({ value, last: null }))
        : kept.turns.map((turn) => ({ value: JSON.stringify({ turn }) })),
    ),
  ),
  deviceId: Effect.succeed("mac"),
  entry: (key: string) => Effect.sync(() => kept.entries.get(key)),
  entryRemoved: (key: string) => Effect.sync(() => kept.entries.get(key) === null),
  mutate: answering(kept.mutate),
  onSynced: vi.fn(),
  undisturbed: <A>(work: A) => work,
  ownsAccountData: Effect.succeed(true),
}));
vi.mock("./settings.ts", () => ({
  getProviderSettings: Effect.succeed({ agents: [{ id: "cc", kind: "claude" }] }),
}));

const { getChat, saveChat, listChats } = await import("./chats.ts");

const record = (over: Partial<ChatRecord> = {}): ChatRecord => ({
  id: "c1",
  title: "Plan",
  provider: "cc",
  sessionId: null,
  sessionOwned: false,
  lastResponseId: null,
  device: { id: "mac", name: "Mac" },
  createdAt: 1,
  updatedAt: 10,
  tabs: [],
  ...over,
});
const turn = (id: string, over: Partial<ChatTurn> = {}): ChatTurn => ({
  id,
  role: id.startsWith("u-") ? "user" : "assistant",
  text: "",
  ...over,
});
const edit = (over: Partial<ChatSave> = {}): ChatSave => ({
  chat: record(),
  turns: [],
  turnIds: ["u-1", "a-1"],
  removed: [],
  settled: true,
  ...over,
});
const written = async (save: ChatSave, recovering = false) => {
  await run(saveChat(save, "copy", recovering));
  return kept.mutate.mock.lastCall;
};

beforeEach(() => {
  kept.mutate.mockClear();
  kept.entries = new Map([["chat/c1", record()]]);
  kept.turns = [turn("u-1", { text: "Hi" }), turn("a-1")];
});

it("writes a new chat whole, on this device when its agent runs here", async () => {
  kept.entries.clear();
  const turns = [turn("u-1", { text: "Hi" })];
  expect(
    await written(
      edit({ chat: record({ device: null }), turns, turnIds: ["u-1"], settled: false }),
    ),
  ).toStrictEqual([
    [
      { op: "chat.set", chat: record() },
      { op: "turns", chat: "c1", put: turns, order: ["u-1"] },
    ],
    300,
  ]);
  expect(
    await written(edit({ chat: record({ provider: "gone", device: null }), turnIds: [] })),
  ).toStrictEqual([[{ op: "chat.set", chat: record({ provider: "gone", device: null }) }], 100]);
});

it("writes only what changed, and nothing to a chat that was deleted", async () => {
  expect(await written(edit())).toStrictEqual([[], 100]);
  expect(await written(edit({ chat: record({ title: "New" }) }))).toStrictEqual([
    [{ op: "chat.set", chat: { id: "c1", title: "New" } }],
    100,
  ]);
  kept.mutate.mockClear();
  kept.entries.set("chat/c1", null);
  await run(saveChat(edit({ chat: record({ title: "New" }) }), "copy"));
  expect(kept.mutate).not.toHaveBeenCalled();
});

it("writes the order when turns moved, and removes only stored turns it took out", async () => {
  expect(await written(edit({ turnIds: ["a-1", "u-1"] }))).toStrictEqual([
    [{ op: "turns", chat: "c1", put: [], order: ["a-1", "u-1"] }],
    100,
  ]);
  expect(await written(edit({ turnIds: ["u-1"], removed: ["a-1", "a-9"] }))).toStrictEqual([
    [{ op: "turns", chat: "c1", put: [], order: ["u-1"], removed: ["a-1"] }],
    100,
  ]);
});

it("recovers only what went further than the saved turns, without reviving a deleted one", async () => {
  kept.entries.set("turn/c1/a-2", null);
  kept.turns.push(turn("a-3", { finishedAt: 5 }));
  const further = turn("a-1", { text: "More" });
  expect(
    await written(
      edit({
        turnIds: ["u-1", "a-1", "a-2", "a-3", "a-4"],
        turns: [
          turn("u-1", { text: "Hi" }),
          further,
          turn("a-2", { text: "deleted" }),
          turn("a-3", { finishedAt: 4, text: "older" }),
          turn("a-4", { text: "new" }),
        ],
      }),
      true,
    ),
  ).toStrictEqual([
    [
      {
        op: "turns",
        chat: "c1",
        put: [further, turn("a-4", { text: "new" })],
        order: ["u-1", "a-1", "a-3", "a-4"],
      },
    ],
    100,
  ]);
});

it("only adds missing turns when what it recovers is older than the chat", async () => {
  const missing = turn("a-4", { text: "new" });
  const older = record({ updatedAt: 9, title: "Old" });
  expect(
    await written(
      edit({
        chat: older,
        turns: [turn("a-1", { text: "Longer" }), missing],
        turnIds: ["a-4"],
        removed: ["u-1"],
      }),
      true,
    ),
  ).toStrictEqual([
    [{ op: "turns", chat: "c1", put: [missing], order: ["u-1", "a-1", "a-4"] }],
    100,
  ]);
  expect(await written(edit({ chat: older, turnIds: [], removed: ["u-1"] }), true)).toStrictEqual([
    [],
    100,
  ]);
});

it("keeps what a newer Otter wrote in a message, unknown to this one", async () => {
  kept.entries.set("chat/c1", record());
  const newer = { ...turn("a-9", { text: "Hi" }), items: [{ kind: "chart", bars: [1, 2] }] };
  kept.turns = [newer];
  expect((await run(getChat("c1")))?.turns).toEqual([newer]);
});

it("keeps older and newer chats whole when other rows are unreadable", async () => {
  const older = { id: "old", provider: "gone", title: "Old" };
  const newer = { ...record(), future: { tools: ["new"] } };
  kept.listings = [
    JSON.stringify(older),
    "{",
    JSON.stringify({ id: "broken" }),
    JSON.stringify(newer),
  ];
  expect((await run(listChats("copy"))).chats).toStrictEqual([
    record({ ...older, createdAt: 0, updatedAt: 0, device: null }),
    newer,
  ]);
});
