import type { BackgroundWork } from "@otter/contracts/agent-provider";
import { agentActivity } from "@otter/core/extension-kit";
import { setTestHost, testClock, type Platform } from "@otter/core/testing";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { createBackground, RECHECK_MS } from "./background.ts";
import type { Gateway } from "./gateway.ts";
import type { Session } from "./session.ts";

const log = vi.fn();
setTestHost({ kind: "desktop", appVersion: "test", log } as unknown as Platform);

const LIST = "sessions.processes.list";
const SECRET = "curl -H token=hunter2";
const OUTPUT = "output-hunter3";

const command = (instanceId: string, name: string, over: object = {}) => ({
  processId: `p-${instanceId}`,
  instanceId,
  name,
  status: "running",
  startedAt: 5,
  tail: OUTPUT,
  ...over,
});
const call = (title: string | undefined, name = "gateway_exec") => ({
  role: "assistant",
  content: [
    { type: "toolCall", id: "c", name, arguments: { command: SECRET, ...(title && { title }) } },
  ],
});

let time: Awaited<ReturnType<typeof testClock>>;
let activity: ReturnType<typeof agentActivity>;
let told: BackgroundWork[][];
let rows: Record<string, unknown>[];
let processes: unknown[];
let history: unknown[];
let answer: (method: string) => unknown;
let connection: { current: { client: Gateway["client"]; ready: unknown } | null };
const request = vi.fn<(method: string, params: unknown) => void>();

function connect(methods = [LIST]): Gateway {
  const g = {
    methods,
    client: {
      request: (method: string, params: unknown) =>
        Effect.promise(async () => {
          request(method, params);
          const special = await answer(method);
          if (special !== undefined) return special;
          if (method === "sessions.list") return { sessions: rows };
          if (method === LIST) return { processes };
          return { messages: history };
        }),
    },
  } as unknown as Gateway;
  connection.current = { client: g.client, ready: Effect.succeed(g) };
  return g;
}

function start() {
  return createBackground(
    { connection, activity } as unknown as Session,
    (key) => key !== "unwatched",
    (work) => told.push(work),
  );
}
const calls = (method: string) => request.mock.calls.filter(([name]) => name === method).length;

beforeEach(async () => {
  time = await testClock();
  activity = time.sync(Effect.sync(() => agentActivity()));
  told = [];
  rows = [{ key: "s", updatedAt: 1, backgroundProcessCount: 1 }];
  processes = [command("1", "Watch the release")];
  history = [call("Watch the release")];
  answer = () => undefined;
  connection = { current: null };
  request.mockClear();
  log.mockClear();
});
afterEach(() => {
  activity.close();
  return time.close();
});

const work = (commands: BackgroundWork["commands"], waiting = false) => [
  { sessionId: "s", waiting, commands },
];

it("names a command only by the title its agent gave it", async () => {
  connect();
  processes = [
    command("1", "Watch the release"),
    command("2", SECRET),
    command("3", "done", { status: "completed" }),
  ];
  history = [call("Watch the release", "exec"), call(undefined), call("Not a command", "browse")];
  start().changed("s");
  await time.adjust(1_000);
  expect(told).toEqual([
    work([
      { id: "1", title: "Watch the release", startedAt: 5 },
      { id: "2", startedAt: 5 },
    ]),
  ]);
  const said = JSON.stringify([told, log.mock.calls]);
  expect(said).not.toContain("hunter");
});

it("says a session waits only when the gateway does", async () => {
  connect();
  rows[0].waitingForBackgroundProcess = true;
  start().changed("s");
  await time.adjust(1_000);
  expect(told).toEqual([work([{ id: "1", title: "Watch the release", startedAt: 5 }], true)]);
});

it("follows what's left, and stops asking once nothing is", async () => {
  connect();
  start().changed("s");
  await time.adjust(1_000);
  // Its event was dropped: the next check finds out.
  rows = [{ key: "s", updatedAt: 2 }];
  await time.adjust(RECHECK_MS);
  expect(told.at(-1)).toEqual([]);
  const asked = calls("sessions.list");
  await time.adjust(RECHECK_MS * 3);
  expect(calls("sessions.list")).toBe(asked);
});

it("keeps what ran through one failed read, and drops it at the second", async () => {
  connect();
  rows = [];
  start().changed("s");
  await time.adjust(1_000);
  const ran = work([{ id: "1", title: "Watch the release", startedAt: 5 }]);
  expect(told).toEqual([ran]);
  // An answer that can't be read fails as a refusal does.
  answer = (method) => (method === LIST ? {} : undefined);
  await time.adjust(RECHECK_MS);
  expect(told).toEqual([ran]);
  await time.adjust(RECHECK_MS);
  expect(told).toEqual([ran, []]);
});

it("asks again when the first read fails", async () => {
  connect();
  rows = [];
  answer = (method) => (method === LIST ? {} : undefined);
  start().changed("s");
  await time.adjust(1_000);
  expect(told).toEqual([]);
  answer = () => undefined;
  await time.adjust(RECHECK_MS);
  expect(told).toHaveLength(1);
});

it("asks once for a burst of changes", async () => {
  connect();
  const background = start();
  background.changed("s");
  await time.adjust(500);
  background.changed("s");
  await time.adjust(1_000);
  expect(calls("sessions.list")).toBe(1);
});

it("counts the commands of a gateway that can't list them", async () => {
  connect([]);
  rows[0].backgroundProcessCount = 2;
  start().changed("s");
  await time.adjust(1_000);
  expect(told).toEqual([work([{ id: "0" }, { id: "1" }])]);
  expect(calls(LIST)).toBe(0);
});

it("says nothing for a gateway that doesn't count, or a session no chat has", async () => {
  connect();
  rows = [{ key: "s" }, { key: "unwatched", backgroundProcessCount: 1 }];
  start().changed("s");
  await time.adjust(1_000);
  expect(told).toEqual([]);
});

it("finds a changed session past the end of the list", async () => {
  connect();
  rows = [];
  start().changed("s");
  await time.adjust(1_000);
  expect(told).toEqual([work([{ id: "1", title: "Watch the release", startedAt: 5 }])]);
});

it("forgets what ran once the gateway is lost, and reads it again from the next", async () => {
  const first = connect();
  const background = start();
  background.changed("s");
  await time.adjust(1_000);
  connection.current = null;
  background.lost(first.client);
  expect(told.at(-1)).toEqual([]);
  const next = connect();
  background.sync(next, rows, background.begin());
  await time.adjust(0);
  expect(told.at(-1)).toHaveLength(1);
  background.lost(first.client);
  expect(told.at(-1)).toHaveLength(1);
});

it("ignores a late answer from an old connection or an older list", async () => {
  const old = connect();
  const background = start();
  let release: (answer: unknown) => void = () => {};
  answer = (method) => (method === LIST ? new Promise((done) => (release = done)) : undefined);
  background.sync(old, rows, background.begin());
  await time.adjust(0);
  answer = () => undefined;
  background.sync(old, [{ key: "s" }], background.begin());
  release({ processes });
  await time.adjust(0);
  expect(told).toEqual([]);

  answer = (method) => (method === LIST ? new Promise((done) => (release = done)) : undefined);
  background.sync(old, rows, background.begin());
  await time.adjust(0);
  connect();
  release({ processes });
  await time.adjust(0);
  expect(told).toEqual([]);
});

it("tells a new watcher what it already knows", async () => {
  connect();
  const background = start();
  background.changed("s");
  await time.adjust(1_000);
  background.tell();
  expect(told[1]).toEqual(told[0]);
});
