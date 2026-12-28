import { evaluate } from "@otter/runtime/effects";
import * as Deferred from "effect/Deferred";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import * as Effect from "effect/Effect";
import { afterAll, describe, expect, it, vi } from "vite-plus/test";

const outcomes: Record<string, unknown> = {};
const provider = {
  sendTurn: (input: { requestId: string; input: string }, _: unknown, emit: Function) =>
    evaluate(() => {
      const outcome = outcomes[input.input];
      if (outcome instanceof Error) throw outcome;
      emit({ requestId: input.requestId, ...(outcome as object) });
    }),
};
const types = new Map([
  [
    "openclaw",
    {
      kind: "openclaw",
      displayName: "OpenClaw",
      defaults: { enabled: true },
      create: () => provider,
    },
  ],
]);
vi.mock("@otter/runtime/extensions", () => ({ registeredAgents: () => types }));
vi.mock("./settings.ts", () => ({
  agentSecrets: () => ({}),
  getAgentEntry: (id: string) =>
    Effect.succeed(
      id === "home" ? { id, kind: "openclaw", name: "Home", settings: {} } : undefined,
    ),
}));
const broadcast = vi.fn();
vi.mock("@otter/runtime/events", () => ({ broadcast }));
const failure = vi.fn();
const info = vi.fn();
vi.mock("@otter/runtime/logger", async (original) => ({
  ...(await original<typeof import("@otter/runtime/logger")>()),
  logger: { info, failure },
}));

const { makeTurns } = await import("./turns.ts");
const scope = Scope.makeUnsafe();
const { sendTurn } = await Effect.runPromise(Scope.provide(makeTurns, scope));
afterAll(() => Effect.runPromise(Scope.close(scope, Exit.void)));
const { UserError } = await import("@otter/runtime/logger");
const { TurnRefused } = await import("./attachments.ts");

async function send(input: string, outcome: unknown) {
  outcomes[input] = outcome;
  failure.mockClear();
  info.mockClear();
  broadcast.mockClear();
  await Effect.runPromise(sendTurn("home", { requestId: input, input } as never));
  await new Promise((resolve) => setTimeout(resolve));
}

describe("an agent's turn", () => {
  it("reports how it failed by its code alone, tagged with the agent", async () => {
    await send("a", {
      type: "error",
      message: "agent_error: Couldn't read Synthetic-Tax-Return-2026.pdf",
    });
    expect(failure).toHaveBeenCalledWith(
      "agent",
      "An agent's turn failed",
      new Error("agent_error"),
      { agent: "openclaw", phase: "turn", reason: "other" },
    );
    expect(JSON.stringify(failure.mock.calls)).not.toContain("Synthetic");
    expect(broadcast).toHaveBeenCalledWith("agent:chatEvent", {
      requestId: "a",
      type: "error",
      message: "agent_error: Couldn't read Synthetic-Tax-Return-2026.pdf",
    });

    await send("a2", { type: "error", message: "http_502" });
    expect(failure.mock.calls[0]![2]).toEqual(new Error("http_502"));

    await send("a3", { type: "error", message: "Synthetic-Tax-Return-2026.pdf failed" });
    expect(failure.mock.calls[0]![2]).toEqual(new Error("agent_error"));

    await send("a4", {
      type: "error",
      message: "confidential_board_minutes: couldn't read the attachment",
    });
    expect(failure.mock.calls[0]![2]).toEqual(new Error("agent_error"));
    expect(JSON.stringify(failure.mock.calls)).not.toContain("confidential_board_minutes");
  });

  it.each([
    ["No conversation found with session ID: 1a2b", "session_missing"],
    ["Prompt is too long", "context_full"],
    ["You've hit your usage limit", "usage_limit"],
    ["Please log in again", "sign_in"],
    ["fetch failed", "network"],
    ["", "no_detail"],
  ])("gives the reason for a vague failure: %s", async (text, reason) => {
    await send(reason, { type: "error", message: text ? `agent_error: ${text}` : "agent_error" });
    expect(failure.mock.calls[0]!.slice(2)).toEqual([
      new Error("agent_error"),
      { agent: "openclaw", phase: "turn", reason },
    ]);
  });

  it("doesn't report what the user did or has to fix", async () => {
    await send("b", { type: "error", message: "cancelled" });
    await send("c", { type: "error", message: "unauthorized" });
    await send("d", { type: "done", responseId: null });
    expect(failure).not.toHaveBeenCalled();
  });

  it("tells the chat what it refused, naming the user's file, and reports nothing", async () => {
    await send("f", new TurnRefused("'Confidential-Board-Deck.xlsx' is no longer attached."));
    expect(failure).not.toHaveBeenCalled();
    expect(JSON.stringify(info.mock.calls)).not.toContain("Confidential");
    expect(broadcast).toHaveBeenCalledWith("agent:chatEvent", {
      requestId: "f",
      type: "error",
      message: "refused: 'Confidential-Board-Deck.xlsx' is no longer attached.",
    });

    await send(
      "f2",
      new TurnRefused(
        "Couldn't read 'Confidential-Board-Deck.xlsx'.",
        "Couldn't read a chat attachment.",
      ),
    );
    expect(failure).toHaveBeenCalledTimes(1);
    expect(failure.mock.calls[0]![2]).toBeInstanceOf(UserError);
    expect((failure.mock.calls[0]![2] as { reported?: string }).reported).toBe(
      "Couldn't read a chat attachment.",
    );
    expect(broadcast).toHaveBeenCalledWith("agent:chatEvent", {
      requestId: "f2",
      type: "error",
      message: "refused: Couldn't read 'Confidential-Board-Deck.xlsx'.",
    });

    await send("g", { type: "error", message: "refused: Those files are too large." });
    expect(failure).not.toHaveBeenCalled();
  });

  it("reports a crash by a stable code without its message or cause, and tells the chat", async () => {
    const crash = new Error("gateway rejected\n    at Synthetic-Tax-Return-2026.pdf:1:1", {
      cause: new Error("detail Confidential-Board-Deck.xlsx"),
    });
    await send("e", crash);
    expect(failure).toHaveBeenCalledTimes(1);
    expect(failure).toHaveBeenCalledWith(
      "agent",
      "An agent's turn crashed",
      new Error("turn_crashed"),
      {
        agent: "openclaw",
        phase: "turn",
      },
    );
    const reported = failure.mock.calls[0]![2] as Error;
    expect(reported.cause).toBeUndefined();
    expect(reported.stack).not.toContain("Synthetic");
    expect(reported.stack).not.toContain("Confidential");
    expect(JSON.stringify(failure.mock.calls)).not.toMatch(/Synthetic|Confidential/);
    expect(broadcast).toHaveBeenCalledWith("agent:chatEvent", {
      requestId: "e",
      type: "error",
      message: "unreachable",
    });
  });
});

it("ignores an agent's late event after shutdown", async () => {
  const send = vi.spyOn(provider, "sendTurn");
  const started = Deferred.makeUnsafe<(event: unknown) => void>();
  const interrupted = Deferred.makeUnsafe<void>();
  send.mockImplementationOnce((_input, _settings, emit) =>
    Effect.gen(function* () {
      Deferred.doneUnsafe(
        started,
        Effect.succeed((event: unknown) => emit(event)),
      );
      yield* Effect.never.pipe(Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)));
    }),
  );
  const session = Scope.makeUnsafe();
  const running = await Effect.runPromise(Scope.provide(makeTurns, session));
  await Effect.runPromise(running.sendTurn("home", { requestId: "stopped", input: "hi" }));
  const emit = await Effect.runPromise(Deferred.await(started));
  await Effect.runPromise(Scope.close(session, Exit.void));
  broadcast.mockClear();
  emit({ requestId: "stopped", type: "done" });
  expect(broadcast).not.toHaveBeenCalled();
  expect(Deferred.isDoneUnsafe(interrupted)).toBe(true);
  send.mockRestore();
});

it("keeps a send open after the provider returns and reports its terminal event once", async () => {
  const started = Deferred.makeUnsafe<(event: unknown) => void>();
  const spy = vi.spyOn(provider, "sendTurn").mockImplementationOnce((_input, _settings, emit) =>
    Effect.sync(() => {
      Deferred.doneUnsafe(
        started,
        Effect.succeed((event: unknown) => emit(event)),
      );
    }),
  );
  const session = Scope.makeUnsafe();
  try {
    const running = await Effect.runPromise(Scope.provide(makeTurns, session));
    await Effect.runPromise(running.sendTurn("home", { requestId: "stream", input: "hi" }));
    const emit = await Effect.runPromise(Deferred.await(started));
    await Effect.runPromise(Effect.yieldNow);
    broadcast.mockClear();
    failure.mockClear();
    emit({ requestId: "stream", type: "delta", text: "first" });
    emit({ requestId: "stream", type: "error", message: "timeout" });
    expect(spy).toHaveBeenCalledOnce();
    expect(broadcast.mock.calls.map(([, event]) => event.type)).toEqual(["delta", "error"]);
    expect(failure).toHaveBeenCalledOnce();
  } finally {
    await Effect.runPromise(Scope.close(session, Exit.void));
    spy.mockRestore();
  }
});
