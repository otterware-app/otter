import { expect, it } from "vite-plus/test";
import { chatBackground, presentBackgroundWork } from "./background-work.ts";

const present = (titles: (string | undefined)[], waiting = false) =>
  presentBackgroundWork({
    sessionId: "s",
    waiting,
    commands: titles.map((title, i) => ({ id: `${i}`, title, startedAt: i })),
  });

it("words what runs as T3 Code does", () => {
  expect(present(["Watch the release"]).title).toBe("Running · Watch the release");
  expect(present([undefined]).title).toBe("Running a command");
  expect(present(["Watch the release"], true).title).toBe("Waiting · Watch the release");
  expect(present([undefined], true).title).toBe("Waiting on a command");
  expect(present(["A", undefined, "B"])).toMatchObject({
    title: "Running 3 commands",
    description: "A, B",
    items: [{ label: "A" }, { label: "Command" }, { label: "B" }],
  });
  expect(present(["A", "B"], true).title).toBe("Waiting on 2 commands");
});

it("times only a command on its own", () => {
  expect(present(["A"]).startedAt).toBe(0);
  expect(present(["A", "B"]).startedAt).toBeUndefined();
});

it("belongs to the chat with that agent's session, while no run goes", () => {
  const work = { sessionId: "s", waiting: false, commands: [{ id: "1" }] };
  const s = { runs: {}, background: { "claw-1": [work] } };
  const chat = { id: "c", provider: "claw-1", sessionId: "s" };
  expect(chatBackground(s, chat)).toBe(work);
  expect(chatBackground(s, { ...chat, provider: "claw-2" })).toBeNull();
  expect(chatBackground(s, { ...chat, sessionId: null })).toBeNull();
  const run = { requestId: "r", convoId: "c", provider: "claw-1" };
  expect(chatBackground({ ...s, runs: { c: run } }, chat)).toBeNull();
});
