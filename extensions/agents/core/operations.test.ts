import { answering } from "@otter/runtime/testing";
import type { AgentOperations } from "@otter/contracts/agent-operations";
import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import { afterAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { bindAccountEvents } from "@otter/runtime/account-copy";
import { operationRegistry } from "@otter/runtime/operations";
import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/testing";
import { turnChat } from "./turn-chats.ts";

const save = vi.fn(async () => "created");
const enable = vi.fn(async () => {});
const runs = vi.fn(async () => []);
const send = vi.fn(async () => {});
const resume = vi.fn(async () => false);
const answer = vi.fn(async () => {});
const approval = vi.fn(async () => {});
const watch = vi.fn(async () => {});
const delivered = vi.fn(async () => {});
const read = vi.fn(async () => ({ name: "preview" }));
const upload = vi.fn(async () => {});
const browserInput = vi.fn(async () => {});
const browserEvents = vi.fn(async () => null);
const browserView = vi.fn(async () => null);
const fork = vi.fn(async () => "new");
const notifyAsk = vi.fn();
const watchWindow = vi.fn();
const setPresence = vi.fn();
const refreshProviders = vi.fn(() => Effect.void);
vi.mock("./providers.ts", () => ({ refreshProviders }));
vi.mock("./scheduling.ts", () => ({
  saveScheduledTask: answering(save),
  setScheduledTaskEnabled: answering(enable),
  scheduledTaskRuns: answering(runs),
}));
vi.mock("./turns.ts", () => ({
  makeTurns: Effect.succeed({ sendTurn: answering(send), resumeTurn: answering(resume) }),
  answerQuestion: answering(answer),
  respondApproval: answering(approval),
}));
vi.mock("./sessions.ts", () => ({
  watchSessions: answering(watch),
  agentDelivered: answering(delivered),
  readFile: answering(read),
  browserUpload: answering(upload),
  browserInput: answering(browserInput),
  browserEvents: answering(browserEvents),
  browserView: answering(browserView),
  forkSession: answering(fork),
}));
vi.mock("./notifications.ts", () => ({ makeNotifications: Effect.succeed({ notifyAsk }) }));
vi.mock("@otter/runtime/identity/realtime", () => ({
  realtime: { current: () => ({ setWatching: watchWindow, setWindowPresence: setPresence }) },
}));
const { agentOperations } = await import("./operations.ts");
const scope = Scope.makeUnsafe();
const registry = operationRegistry();
registry.bind("agent", await Effect.runPromise(Scope.provide(agentOperations, scope)));
afterAll(() => Effect.runPromise(Scope.close(scope, Exit.void)));

const write = vi.fn(async () => {});
beforeEach(() => {
  vi.clearAllMocks();
  setTestHost({ files: { write } } as unknown as Platform);
  bindAccountEvents("current");
});
const call = (name: keyof AgentOperations, params: unknown) =>
  Effect.runPromise(registry.request("agent:" + name, params));
const ref = { owner: "current", provider: " home " };
const task = { name: " Brief ", prompt: " Go ", schedule: { kind: "every", everyMs: 60_000 } };

it("does not turn a malformed provider selection into a refresh of every agent", async () => {
  for (const provider of ["", null, 0])
    await expect(call("refreshProviders", { ...ref, provider })).rejects.toThrow(/agent/);
  expect(refreshProviders).not.toHaveBeenCalled();
  await call("refreshProviders", ref);
  expect(refreshProviders).toHaveBeenLastCalledWith(["home"]);
  await call("refreshProviders", { owner: "current" });
  expect(refreshProviders).toHaveBeenLastCalledWith(undefined);
});

describe("scheduled operations", () => {
  it("only creates from an explicit null id and reports the saved id", async () => {
    await expect(call("saveScheduled", { ...ref, id: null, task })).resolves.toEqual({
      id: "created",
    });
    expect(save).toHaveBeenCalledWith("home", null, { ...task, name: "Brief", prompt: "Go" });
    for (const id of [" ", 42, undefined])
      await expect(call("saveScheduled", { ...ref, id, task })).rejects.toThrow(/task id/);
    expect(save).toHaveBeenCalledOnce();
  });

  it("does not accidentally pause a task or acknowledge a refused operation", async () => {
    for (const enabled of [undefined, 0, "true"])
      await expect(call("setScheduledEnabled", { ...ref, id: "daily", enabled })).rejects.toThrow();
    expect(enable).not.toHaveBeenCalled();
    enable.mockRejectedValueOnce(new Error("Schedule changed"));
    await expect(
      call("setScheduledEnabled", { ...ref, id: " daily ", enabled: false }),
    ).rejects.toThrow("Schedule changed");
    expect(enable).toHaveBeenCalledWith("home", "daily", false);
  });

  it("bounds and rounds history limits before requesting any runs", async () => {
    for (const [limit, wanted] of [
      [-1, 1],
      [140, 100],
      [2.5, 2],
      [Infinity, 20],
    ]) {
      await call("scheduledRuns", { ...ref, id: "daily", limit });
      expect(runs).toHaveBeenLastCalledWith("home", "daily", wanted);
    }
  });
});

describe("chat operations", () => {
  const request = { ...ref, requestId: "req", chatId: "local", input: " Hello " };
  const item = {
    id: "one",
    path: "assistant-attachments/one-notes..txt",
    name: "notes..txt",
    mime: "text/plain",
    size: 1,
    kind: "file",
  };

  it("validates the turn before associating its request with a chat", async () => {
    await expect(call("send", { ...request, provider: " " })).rejects.toThrow("Choose an agent");
    await expect(call("resume", request)).rejects.toThrow(/session id/);
    expect(turnChat("req")).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    expect(resume).not.toHaveBeenCalled();
  });

  it("keeps a staged filename with adjacent dots and preserves the exact message", async () => {
    await expect(call("send", { ...request, attachments: [item] })).resolves.toEqual({ ok: true });
    expect(send).toHaveBeenCalledWith(
      "home",
      expect.objectContaining({ requestId: "req", input: " Hello ", attachments: [item] }),
    );
    expect(turnChat("req")).toBe("local");
    await expect(call("resume", { ...request, sessionId: " restored " })).resolves.toEqual({
      resumed: false,
    });
    expect(resume).toHaveBeenCalledWith("home", { requestId: "req", sessionId: "restored" });
  });

  it("never sends just the text or a partial attachment list", async () => {
    await expect(call("send", { ...request, input: 5, attachments: [item] })).rejects.toThrow();
    for (const attachments of [
      [item, { ...item, path: "assistant-attachments/../bad" }],
      Array(1),
      [{ ...item, size: Infinity }],
      Array.from({ length: 11 }, () => ({ ...item })),
      {},
    ]) {
      await expect(call("send", { ...request, attachments })).rejects.toThrow(/attach|files/);
    }
    expect(send).not.toHaveBeenCalled();
    expect(turnChat("req")).toBeUndefined();
  });

  it("rejects malformed answers without converting them into skips", async () => {
    const card = { ...ref, requestId: "req", questionId: "quiz" };
    for (const answers of [undefined, [], { a: "yes" }, { a: ["yes", false] }, { a: Array(1) }])
      await expect(call("answerQuestion", { ...card, answers })).rejects.toThrow();
    expect(answer).not.toHaveBeenCalled();
    await call("answerQuestion", { ...card, answers: null });
    expect(answer).toHaveBeenCalledWith("home", "req", "quiz", null);
    await expect(
      call("respondApproval", { ...ref, requestId: "req", decision: "once" }),
    ).rejects.toThrow(/approval id/);
    expect(approval).not.toHaveBeenCalled();
    await call("respondApproval", { ...ref, requestId: "req", approvalId: "a", decision: "deny" });
    expect(approval).toHaveBeenCalledWith("home", "req", "a", "deny");
  });

  it("stops a staged batch if the active account changes during a write", async () => {
    write.mockImplementationOnce(async () => {
      bindAccountEvents("next");
    });
    const item = { name: "notes.txt", mime: "text/plain", bytes: Uint8Array.of(1) };
    await expect(call("stageAttachments", { ...ref, items: [item, item] })).rejects.toThrow(
      "account changed",
    );
    expect(write).toHaveBeenCalledOnce();
  });

  it("reports staging failures next to valid attachments", async () => {
    const item = { name: "notes.txt", mime: "text/plain", bytes: Uint8Array.of(1) };
    const result = await call("stageAttachments", {
      ...ref,
      items: [item, { ...item, bytes: "bad" }, ...Array.from({ length: 9 }, () => ({ ...item }))],
    });
    expect(result).toMatchObject({
      attachments: expect.any(Array),
      errors: [expect.stringMatching(/notes.txt/), expect.stringMatching(/10/)],
    });
    expect(write).toHaveBeenCalledTimes(9);
  });
});

describe("sessions, notifications and browser control", () => {
  const tab = { ...ref, targetId: " tab " };
  it("preserves intentional empty watches and sessionless file links", async () => {
    await expect(call("watch", { ...ref, sessions: [] })).resolves.toEqual({ ok: true });
    expect(watch).toHaveBeenCalledWith("home", []);
    await expect(call("watch", { ...ref, sessions: [{ id: "", since: 0 }] })).rejects.toThrow(
      /session id/,
    );
    await expect(call("watch", { ...ref, sessions: Array(1) })).rejects.toThrow(/session id/);
    await expect(
      call("watch", { ...ref, sessions: [{ id: "s", since: 0, cursor: false }] }),
    ).rejects.toThrow(/cursor/);
    expect(watch).toHaveBeenCalledOnce();
    await call("readFile", { ...ref, sessionId: "", href: " file " });
    expect(read).toHaveBeenCalledWith("home", "", "file");
    await expect(
      call("fork", { ...ref, sessionId: "s", before: { fromEnd: -1 } }),
    ).rejects.toThrow();
    expect(fork).not.toHaveBeenCalled();
  });

  it("keeps a delivered notification scoped to its session", async () => {
    await expect(call("delivered", { ...ref, sessionKey: " " })).rejects.toThrow(/session/);
    expect(delivered).not.toHaveBeenCalled();
    await call("delivered", { ...ref, sessionKey: " session ", kind: "message" });
    expect(delivered).toHaveBeenCalledWith("session", "message");
    for (const name of ["noteSent", "noteResolved"] as const)
      await expect(call(name, { ...ref, session: "" })).rejects.toThrow(/session/);
  });

  it("keeps the correct tab, clamps dimensions and preserves explicit release", async () => {
    await call("browserView", { ...ref, sessionId: "s", width: 2200, height: 100 });
    expect(browserView).toHaveBeenCalledWith(
      "home",
      "s",
      expect.objectContaining({ width: 2000, height: 320 }),
    );
    await call("browserInput", { ...tab, take: false });
    expect(browserInput).toHaveBeenCalledWith(
      "home",
      expect.objectContaining({ targetId: "tab", take: false }),
    );
    await expect(call("browserInput", { ...tab, events: Array(1) })).rejects.toThrow(/input/);
    expect(browserInput).toHaveBeenCalledOnce();
    await expect(call("browserEvents", { ...tab, waitMs: 30_000 })).resolves.toBeNull();
    expect(browserEvents).toHaveBeenCalledWith(
      "home",
      expect.objectContaining({ targetId: "tab", waitMs: 25_000 }),
    );
  });

  it("does not mistake a malformed browser upload for cancelling the picker", async () => {
    await expect(
      call("browserUpload", { ...tab, files: [{ name: "notes", data: "" }, null] }),
    ).rejects.toThrow(/file/i);
    await expect(call("browserUpload", { ...tab, files: Array(1) })).rejects.toThrow(/file/i);
    expect(upload).not.toHaveBeenCalled();
    await call("browserUpload", { ...tab, files: [] });
    expect(upload).toHaveBeenCalledWith("home", expect.objectContaining({ files: [] }));
  });

  it("only clears presence or a watched session on explicit requests", async () => {
    const source = { ...ref, window: "w" };
    await expect(call("watching", source)).rejects.toThrow(/session/);
    await expect(call("presence", { ...source, active: 0 })).rejects.toThrow(/presence/);
    expect(watchWindow).not.toHaveBeenCalled();
    expect(setPresence).not.toHaveBeenCalled();
    await call("presence", { ...source, active: false });
    expect(setPresence).toHaveBeenCalledWith("w", false);
  });

  it("keeps notice fields and only accepts events from the active account", async () => {
    const notice = {
      ...ref,
      kind: "question",
      key: "key",
      title: " Ask ",
      options: ["Yes", "No"],
      appFocused: true,
      viewing: false,
    };
    await expect(call("notifyAsk", { ...notice, owner: "other" })).rejects.toThrow(
      "account changed",
    );
    await expect(call("notifyAsk", notice)).resolves.toEqual({ ok: true });
    expect(notifyAsk).toHaveBeenCalledOnce();
    expect(notifyAsk).toHaveBeenCalledWith(
      "home",
      expect.objectContaining({
        kind: "question",
        title: "Ask",
        options: ["Yes", "No"],
        appFocused: true,
        viewing: false,
      }),
    );
    await call("watching", { ...ref, window: "w", session: null });
    expect(watchWindow).toHaveBeenCalledWith("w", null);
  });
});
