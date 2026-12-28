import { describe, expect, it } from "vite-plus/test";
import type { ChatTurn, ChatTurnItem } from "@otter/contracts/chats";
import { layoutReplies } from "./chat-runs.ts";
import {
  callTurns,
  contextLabel,
  deliveryLabel,
  senderName,
  openingCompactions,
  transcriptRows,
  type MessageRow,
  type ReplyRow,
} from "./transcript.ts";

const text = (t: string): ChatTurnItem => ({ kind: "text", text: t });
const step = (output?: string): ChatTurnItem => ({
  kind: "step",
  step: { kind: "command", title: "ls" },
  ...(output !== undefined && { output }),
});
const compaction = (output?: string): ChatTurnItem => ({
  kind: "step",
  step: { kind: "tool", title: "Compact", compaction: true },
  ...(output !== undefined && { output }),
});

const ask = (id: string, over: Partial<ChatTurn> = {}): ChatTurn => ({
  id,
  role: "user",
  text: id,
  startedAt: 0,
  ...over,
});
const reply = (id: string, items: ChatTurnItem[], over: Partial<ChatTurn> = {}): ChatTurn => ({
  id,
  role: "assistant",
  text: "",
  items,
  startedAt: 0,
  ...over,
});

function rows(
  turns: ChatTurn[],
  {
    streaming = false,
    detached = false,
    retryable = false,
    expanded = new Set<string>(),
  }: Partial<{
    streaming: boolean;
    detached: boolean;
    retryable: boolean;
    expanded: Set<string>;
  }> = {},
) {
  const layouts = layoutReplies(turns, { streaming, asking: false });
  return transcriptRows(turns, layouts, { streaming, detached, retryable, expanded });
}

describe("openingCompactions", () => {
  it("counts the compactions before anything else", () => {
    expect(openingCompactions([compaction(""), compaction(""), text("hi")])).toBe(2);
    expect(openingCompactions([text("hi"), compaction("")])).toBe(0);
    expect(openingCompactions([compaction("")])).toBe(1);
  });
});

describe("a message and what ran before the agent read it", () => {
  it("waits, dashed, while the agent compacts before reading it", () => {
    const turns = [ask("u-1"), reply("a-1", [compaction()])];
    const [message, answer] = rows(turns, { streaming: true }) as [MessageRow, ReplyRow];
    expect(message).toMatchObject({ waiting: true, compaction: null, runStartedAt: 0 });
    // "Working" shows above the message instead, so the reply doesn't say it again.
    expect(answer.working).toBe(false);
    expect(answer.work).toEqual([]);
  });

  it("keeps the compaction's divider above it once done, out of the reply", () => {
    const turns = [ask("u-1"), reply("a-1", [compaction(""), text("Done.")], { finishedAt: 5 })];
    const [message, answer] = rows(turns) as [MessageRow, ReplyRow];
    expect(message.waiting).toBe(false);
    expect(message.compaction).toMatchObject({ step: { compaction: true } });
    expect(answer.answer).toBe("Done.");
    expect(answer.work).toEqual([]);
  });

  it("marks where a steer starts", () => {
    const turns = [
      ask("u-1"),
      reply("a-1", [step("ok"), text("Working on it")]),
      ask("u-2", { intent: "steer" }),
      reply("a-2", [text("Sure")]),
    ];
    const marks = rows(turns, { streaming: true }).flatMap((r) =>
      r.kind === "message" ? [r.steered] : [],
    );
    expect(marks).toEqual([null, "steer"]);
  });
});

describe("a reply", () => {
  it("shows all it does while it runs, and no answer apart", () => {
    const turns = [ask("u-1"), reply("a-1", [step("ok"), text("Found it")])];
    const answer = rows(turns, { streaming: true })[1] as ReplyRow;
    expect(answer).toMatchObject({ live: true, working: true, answer: "" });
    expect(answer.work).toHaveLength(2);
  });

  it("folds its work once done, keeping its answer and the compactions between", () => {
    const turns = [
      ask("u-1"),
      reply("a-1", [step("ok"), compaction(""), step("ok"), text("All done")], {
        finishedAt: 10_000,
      }),
    ];
    const folded = rows(turns)[1] as ReplyRow;
    expect(folded.answer).toBe("All done");
    expect(folded.work).toEqual([compaction("")]);
    const fold = folded.layout?.foldedUnder;
    expect(fold).toBeTruthy();
    const open = rows(turns, { expanded: new Set([fold!]) })[1] as ReplyRow;
    expect(open.work).toHaveLength(3);
  });

  it("offers a retry and says the agent was lost only on the latest, once it stopped", () => {
    const turns = [
      ask("u-1"),
      reply("a-1", [text("first")], { finishedAt: 1, error: "Boom" }),
      ask("u-2"),
      reply("a-2", [text("second")], { finishedAt: 2, error: "Boom" }),
    ];
    const replies = rows(turns, { retryable: true, detached: true }).filter(
      (r): r is ReplyRow => r.kind === "reply",
    );
    expect(replies.map((r) => [r.retry, r.detached])).toEqual([
      [false, false],
      [true, true],
    ]);
    const streaming = rows(turns, { streaming: true, retryable: true, detached: true });
    expect((streaming.at(-1) as ReplyRow).retry).toBe(false);
  });

  it("ignores what's said in a call when finding the latest", () => {
    const turns = [
      ask("u-1"),
      reply("a-1", [text("answer")], { finishedAt: 1, error: "Boom" }),
      reply("a-call", [text("spoken")], { spoken: true, finishedAt: 2 }),
    ];
    const replies = rows(turns, { retryable: true }).filter(
      (r): r is ReplyRow => r.kind === "reply",
    );
    expect(replies.map((r) => r.retry)).toEqual([true, false]);
  });

  it("shows its changes once done", () => {
    const change = {
      title: "Draft",
      action: "created",
      target: { kind: "draft", accountId: "a", id: "d" },
    } as const;
    const turns = [ask("u-1"), reply("a-1", [text("ok")], { changes: [change] })];
    expect((rows(turns, { streaming: true })[1] as ReplyRow).showsChanges).toBe(false);
    expect((rows(turns)[1] as ReplyRow).showsChanges).toBe(true);
  });

  it("keeps multi-stage progress inside work while live and folds it once completed", () => {
    const items = [
      text("Progress A: inspecting files."),
      step("ok"),
      text("Progress B: running checks."),
      step("ok"),
      text("Final answer."),
    ];
    const liveTurns = [ask("u-1"), reply("a-1", items)];
    const liveCollapsed = rows(liveTurns, { streaming: true })[1] as ReplyRow;
    expect(liveCollapsed).toMatchObject({ live: true, answer: "" });
    expect(liveCollapsed.work).toEqual(items);

    const liveExpanded = rows(liveTurns, {
      streaming: true,
      expanded: new Set(["a-1"]),
    })[1] as ReplyRow;
    expect(liveExpanded).toMatchObject({ live: true, answer: "" });
    expect(liveExpanded.work).toEqual(items);

    const doneTurns = [ask("u-1"), reply("a-1", items, { finishedAt: 12_000 })];
    const doneCollapsed = rows(doneTurns)[1] as ReplyRow;
    expect(doneCollapsed.answer).toBe("Final answer.");
    expect(doneCollapsed.work).toEqual([]);
    expect(doneCollapsed.layout?.fold?.label).toBe("Worked for 12s");

    const doneExpanded = rows(doneTurns, { expanded: new Set(["a-1"]) })[1] as ReplyRow;
    expect(doneExpanded.answer).toBe("Final answer.");
    expect(doneExpanded.work).toEqual(items.slice(0, 4));
  });

  it("preserves legitimate repeated progress lines inside work", () => {
    const items = [
      text("Checking the next item."),
      step("ok"),
      text("Checking the next item."),
      step("ok"),
      text("All items verified."),
    ];
    const turns = [ask("u-1"), reply("a-1", items, { finishedAt: 8_000 })];
    const expanded = rows(turns, { expanded: new Set(["a-1"]) })[1] as ReplyRow;
    expect(expanded.work).toEqual(items.slice(0, 4));
    expect(expanded.answer).toBe("All items verified.");
  });

  it("keeps intermediate post-step text inside its fold on an earlier steered reply", () => {
    const turns = [
      ask("u-1"),
      reply("a-1", [text("Starting"), step("ok"), text("Interim note")], { finishedAt: 20_000 }),
      ask("u-2", { intent: "steer", startedAt: 5_000 }),
      reply("a-2", [step("ok"), text("Final answer")], { startedAt: 5_000, finishedAt: 20_000 }),
    ];
    const collapsed = rows(turns);
    const first = collapsed[1] as ReplyRow;
    const second = collapsed[3] as ReplyRow;
    expect(first.answer).toBe("");
    expect(first.work).toEqual([]);
    expect(second.answer).toBe("Final answer");
    expect(second.work).toEqual([]);

    const expanded = rows(turns, { expanded: new Set(["a-1", "a-2"]) });
    expect((expanded[1] as ReplyRow).work).toEqual([
      text("Starting"),
      step("ok"),
      text("Interim note"),
    ]);
    expect((expanded[3] as ReplyRow).work).toEqual([step("ok")]);
  });
});

describe("a run that wrote nothing back", () => {
  const silent = (turns: ChatTurn[], streaming = false) =>
    rows(turns, { streaming }).flatMap((r) => (r.kind === "reply" ? [r.layout?.silent] : []));

  it("says so at its end, once it's over", () => {
    const steered = [
      ask("u-1"),
      reply("a-1", [step("ok")], { finishedAt: 5 }),
      ask("u-2", { intent: "steer" }),
      reply("a-2", [step("ok")], { finishedAt: 5 }),
    ];
    expect(silent(steered)).toEqual([false, true]);
    expect(silent([ask("u-1"), reply("a-1", [step("ok")])], true)).toEqual([false]);
  });

  it("doesn't when it answered, failed, or you asked nothing", () => {
    const over = { finishedAt: 5 };
    expect(silent([ask("u-1"), reply("a-1", [step("ok"), text("Done.")], over)])).toEqual([false]);
    expect(silent([ask("u-1"), reply("a-1", [step("ok")], { ...over, error: "Boom" })])).toEqual([
      false,
    ]);
    expect(silent([reply("a-run:1", [step("ok")], over)])).toEqual([false]);
  });
});

describe("what someone else sent the agent", () => {
  const sender = { sessionId: "agent:main:otter-mail:source" };
  const received = (id: string, said: string) => ({ ...text(said), id, sender });

  it("stands over the run it started, out of the fold and of the answer", () => {
    const turns = [
      reply("a-run:1", [received("r-1", "Check the links"), step("ok"), text("All good.")], {
        finishedAt: 5_000,
      }),
    ];
    const [row] = rows(turns) as [ReplyRow];
    expect(row).toMatchObject({ request: received("r-1", "Check the links"), work: [] });
    expect(row.answer).toBe("All good.");
    expect(row.layout?.fold?.label).toBe("Worked for 5s");
  });

  it("needs no fold when the run only answered it", () => {
    const [row] = rows([
      reply("a-run:1", [received("r-1", "Pick one"), text("Kestrel")], { finishedAt: 5_000 }),
    ]) as [ReplyRow];
    expect(row).toMatchObject({ answer: "Kestrel", work: [] });
    expect(row.layout?.fold).toBeNull();
  });

  it("stays in view where it came into a run you started, once that folds", () => {
    const turns = [
      ask("u-1"),
      reply("a-1", [step("ok"), received("r-2", "Mention harbor"), step("ok"), text("Done.")], {
        finishedAt: 5_000,
      }),
    ];
    const row = rows(turns)[1] as ReplyRow;
    expect(row).toMatchObject({ request: null, answer: "Done." });
    expect(row.work).toEqual([received("r-2", "Mention harbor")]);
  });

  it("is named by its agent, or its task, and never by its session", () => {
    const agents = {
      providers: [{ id: "studio", name: "Studio", models: [{ slug: "main", name: "Juniper" }] }],
      others: [],
    } as unknown as Parameters<typeof senderName>[2];
    expect(senderName(sender, "studio", agents)).toBe("From Juniper");
    expect(senderName({}, "studio", agents)).toBe("From another agent");
    expect(senderName({ scheduled: true, name: "Brief" }, "studio", agents)).toBe(
      "Scheduled · Brief",
    );
    expect(senderName({ scheduled: true }, "studio", agents)).toBe("Scheduled");
  });
});

describe("a call", () => {
  const call = [
    ask("u-1", { spoken: true }),
    reply("a-ack", [text("Yep, heard you.")], { spoken: true, finishedAt: 1 }),
    reply("a-run", [step("ok"), text("The full written answer.")], { finishedAt: 2 }),
    reply("a-said", [text("In short, it's done.")], { spoken: true, finishedAt: 3 }),
  ];

  it("shows what the voice said as one reply, after the agent's written answer", () => {
    const shown = rows(callTurns(call));
    expect(shown.map((r) => r.turn.id)).toEqual(["u-1", "a-run", "a-said"]);
    expect(shown[2].turn.items).toEqual([text("Yep, heard you. In short, it's done.")]);
  });

  it("folds the written answer once the voice has said it", () => {
    const written = rows(callTurns(call))[1] as ReplyRow;
    expect(written).toMatchObject({ answer: "", work: [] });
    expect(written.layout).toMatchObject({ heard: true, fold: { label: "Written answer" } });
    const opened = rows(callTurns(call), { expanded: new Set(["a-run"]) })[1] as ReplyRow;
    expect(opened.work).toHaveLength(2);
  });

  it("keeps the written answer in view while the voice hasn't said it", () => {
    const written = rows(call.slice(0, 3))[2] as ReplyRow;
    expect(written.answer).toBe("The full written answer.");
  });
});

describe("labels", () => {
  it("says what delivered a turn", () => {
    expect(deliveryLabel(reply("a", []))).toBeNull();
    expect(
      deliveryLabel(
        reply("a", [], { startedAt: undefined, delivered: { kind: "automation", name: "Brief" } }),
      ),
    ).toBe("Scheduled · Brief");
    expect(
      deliveryLabel(reply("a", [], { startedAt: undefined, delivered: { kind: "message" } })),
    ).toBe("Sent to you");
    expect(
      deliveryLabel(
        reply("a", [], { startedAt: undefined, delivered: { kind: "message", from: "Ops" } }),
      ),
    ).toBe("From Ops");
    expect(
      deliveryLabel(reply("a", [], { startedAt: undefined, delivered: { kind: "automation" } })),
    ).toBe("Sent to you");
    expect(
      deliveryLabel(
        reply("a", [], { startedAt: undefined, delivered: { kind: "automation", jobId: "gone" } }),
      ),
    ).toBe("Scheduled");
  });

  it("names the mail a message is about", () => {
    expect(contextLabel({ kind: "mail", count: 3, subjects: ["A"] })).toBe("3 conversations");
    expect(contextLabel({ kind: "mail", count: 1, subjects: ["Hello"] })).toBe("Hello");
    expect(contextLabel({ kind: "mail", count: 1, subjects: [] })).toBe("1 conversation");
  });
});
