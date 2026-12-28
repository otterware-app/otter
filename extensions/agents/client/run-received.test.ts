import { expect, it } from "vite-plus/test";
import type { ChatTurn } from "@otter/contracts/chats";
import type { ChatSessionMessage } from "./api.ts";
import { filesMentioned, withReceived, writeText } from "./run-reply.ts";
import { turnsFromMessages, withTranscript } from "./session-transcript.ts";

const sender = { sessionId: "agent:main:otter-mail:source" };
const item = { kind: "text" as const, id: "row-1", text: "See /tmp/plan.md", sender };
const received: ChatSessionMessage = { role: "system", id: "row-1", text: item.text, sender };
const run: ChatTurn[] = [
  { id: "u-1", role: "user", text: "Hi" },
  { id: "a-1", role: "assistant", text: "", items: [{ kind: "text", text: "Hello." }] },
  { id: "a-run:2", role: "assistant", text: "", items: [], startedAt: 5 },
];

it("keeps what was received once, streamed, repeated, or read back", () => {
  const messages: ChatSessionMessage[] = [received, { role: "assistant", text: "On it." }];
  const read = withTranscript(run, "run:2", messages);
  expect(read).toHaveLength(3);
  expect(read[2]).toMatchObject({ id: "a-run:2", items: [item, { text: "On it." }] });
  expect(withReceived(read[2].items!, item)).toEqual(read[2].items);
  expect(withTranscript(read, "run:2", messages)[2].items).toEqual(read[2].items);
});

it("doesn't write the agent's words into it", () => {
  const items = writeText([item], { text: "On it.", replaces: false });
  expect(items).toEqual([item, { kind: "text", id: undefined, text: "On it." }]);
  expect(filesMentioned([item])).toEqual([]);
});

it("reads a session back with a turn for each thing sent, but one steered into a run stays in it", () => {
  const turns = turnsFromMessages([
    { role: "user", text: "Hi" },
    { role: "assistant", text: "Hello." },
    { ...received, id: "row-2", steered: true },
    { role: "assistant", text: "Noted." },
    received,
    { role: "assistant", text: "Done." },
  ]);
  expect(turns.map((turn) => [turn.role, turn.items?.length])).toEqual([
    ["user", undefined],
    ["assistant", 3],
    ["assistant", 2],
  ]);
});

it("knows a run read back with its session, so following it adds no second turn", () => {
  const [turn] = turnsFromMessages([
    { ...received, run: "2" },
    { role: "assistant", text: "Done." },
  ]);
  expect(turn.id).toBe("a-run:2");
});

it("keeps two steers in a row as you sent them when the run is read back", () => {
  const steer = (key: string): ChatTurn[] => [
    { id: `u-1-${key}`, role: "user", text: key, intent: "steer", startedAt: 7 },
    { id: `a-1-${key}`, role: "assistant", text: "", items: [], startedAt: 7 },
  ];
  const turns = [...run.slice(0, 2), ...steer("x"), ...steer("y")];
  const read = withTranscript(turns, "1", [
    { role: "assistant", text: "Hello." },
    { role: "user", text: "x" },
    { role: "user", text: "y" },
    { role: "assistant", text: "All done." },
  ]);
  expect(read.map((turn) => [turn.id, turn.intent])).toEqual([
    ["u-1", undefined],
    ["a-1", undefined],
    ["u-1-x", "steer"],
    ["u-1-y", "steer"],
    ["a-1-y", undefined],
  ]);
  expect(read.at(-1)).toMatchObject({ startedAt: 7, items: [{ text: "All done." }] });
});
