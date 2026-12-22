import { installMailTools } from "./mail-tools.ts";
import { gate } from "@otter/runtime/testing";
import * as Effect from "effect/Effect";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { ChatEvent } from "@otter/contracts/agent-provider";

const state = vi.hoisted(() => ({
  wait: null as Promise<void> | null,
  failDraft: false,
  failThread: null as string | null,
  onSave: null as (() => void) | null,
  refreshed: false,
}));

vi.mock("@otter/runtime/logger", () => ({ logger: { info: vi.fn() } }));

vi.mock("@otter/runtime/connections/account-view", () => ({
  accountViews: () => Effect.succeed([{ id: "home", email: "me@home.example" }]),
}));

vi.mock("@otter/extension-mail/core/operations/mail", () => ({
  mail: {
    listLabels: () => Effect.succeed([{ id: "label-1", name: "Receipts" }]),
    saveDraft: () =>
      Effect.promise(async () => {
        if (state.wait) await state.wait;
        if (state.failDraft) throw new Error("Couldn't save");
        state.onSave?.();
        return { draftId: "draft-1", threadId: "thread-1" };
      }),
    modifyThread: ({ threadId }: { threadId: string }) =>
      Effect.sync(() => {
        if (state.failThread === threadId) throw new Error("Couldn't update");
        state.refreshed = true;
        return { ok: true };
      }),
    createLabel: () => Effect.succeed({ id: "label-1", name: "Receipts" }),
  },
}));

vi.mock("@otter/extension-mail/core/storage/mail-store", () => ({
  getThreadMessages: (_accountId: string, threadId: string) =>
    Effect.sync(() => [{ subject: state.refreshed ? "" : `Subject ${threadId}` }]),
}));

const { runAgentTool, answerToolApproval } =
  await import("@otter/extension-agents/core/tools/index");

beforeEach(() => {
  state.wait = null;
  state.failDraft = false;
  state.failThread = null;
  state.onSave = null;
  state.refreshed = false;
});

describe("agent changes", () => {
  it("records created and edited drafts independently of the tool's input preview", async () => {
    const events: ChatEvent[] = [];
    const caller = {
      mode: () => "full-access" as const,
      turn: () => ({ requestId: "run-1", emit: (event: ChatEvent) => events.push(event) }),
    };
    const args = { body: "A".repeat(5000), subject: "Dinner Saturday", to: "maya@example.com" };
    expect((await Effect.runPromise(runAgentTool(caller, "save_draft", args))).isError).toBe(false);
    expect(
      (await Effect.runPromise(runAgentTool(caller, "save_draft", { ...args, draftId: "draft-1" })))
        .isError,
    ).toBe(false);
    expect(events).toEqual([
      {
        requestId: "run-1",
        type: "change",
        change: {
          action: "created",
          title: "Dinner Saturday",
          target: { kind: "draft", id: "draft-1", accountId: "home" },
        },
      },
      {
        requestId: "run-1",
        type: "change",
        change: {
          action: "updated",
          title: "Dinner Saturday",
          target: { kind: "draft", id: "draft-1", accountId: "home" },
        },
      },
    ]);
  });

  it("doesn't claim a failed save created a draft", async () => {
    state.failDraft = true;
    const emit = vi.fn();
    const result = await Effect.runPromise(
      runAgentTool(
        { mode: () => "full-access", turn: () => ({ requestId: "run-1", emit }) },
        "save_draft",
        { subject: "Dinner" },
      ),
    );
    expect(result.isError).toBe(true);
    expect(emit).not.toHaveBeenCalled();
  });

  it("keeps confirmed changes when a later conversation in the batch fails", async () => {
    state.failThread = "second";
    const emit = vi.fn();
    const result = await Effect.runPromise(
      runAgentTool(
        { mode: () => "full-access", turn: () => ({ requestId: "run-1", emit }) },
        "update_threads",
        { threadIds: ["first", "second"], read: true },
      ),
    );
    expect(result.isError).toBe(true);
    expect(emit).toHaveBeenCalledExactlyOnceWith({
      requestId: "run-1",
      type: "change",
      change: {
        action: "updated",
        title: "Subject first",
        target: { kind: "thread", id: "first", accountId: "home" },
      },
    });
  });

  it.each([
    { archive: true },
    { moveToInbox: true },
    { read: true },
    { read: false },
    { starred: true },
    { starred: false },
    { addLabels: ["Receipts"] },
    { removeLabels: ["Receipts"] },
  ])("records conversation changes for %j", async (operation) => {
    const emit = vi.fn();
    const result = await Effect.runPromise(
      runAgentTool(
        { mode: () => "full-access", turn: () => ({ requestId: "run-1", emit }) },
        "update_threads",
        { threadIds: ["first"], ...operation },
      ),
    );
    expect(result.isError).toBe(false);
    expect(emit).toHaveBeenCalledExactlyOnceWith({
      requestId: "run-1",
      type: "change",
      change: {
        action: "updated",
        title: "Subject first",
        target: { kind: "thread", id: "first", accountId: "home" },
      },
    });
  });

  it("doesn't list changes the user declined", async () => {
    const events: ChatEvent[] = [];
    const emit = (event: ChatEvent) => {
      events.push(event);
      if (event.type === "approval") answerToolApproval(event.approval.id, "deny");
    };
    const result = await Effect.runPromise(
      runAgentTool(
        { mode: () => "approval-required", turn: () => ({ requestId: "run-1", emit }) },
        "create_label",
        { name: "Receipts" },
      ),
    );
    expect(result.isError).toBe(true);
    expect(events.some((event) => event.type === "change")).toBe(false);
  });

  it("attributes a late result to the turn that started it", async () => {
    let requestId = "run-1";
    const emit = vi.fn();
    state.onSave = () => {
      requestId = "run-2";
    };
    await Effect.runPromise(
      runAgentTool({ mode: () => "full-access", turn: () => ({ requestId, emit }) }, "save_draft", {
        subject: "Dinner",
      }),
    );
    expect(emit.mock.calls[0][0].requestId).toBe("run-1");
  });

  it("doesn't make a change that was stopped while it waited behind another", async () => {
    const emit = vi.fn();
    const caller = {
      mode: () => "full-access" as const,
      turn: () => ({ requestId: "run-1", emit }),
    };
    const stop = new AbortController();
    const release = gate();
    state.wait = release.promise;
    const first = Effect.runPromise(runAgentTool(caller, "save_draft", { subject: "First" }));
    const second = Effect.runPromise(
      runAgentTool(caller, "save_draft", { subject: "Second" }, stop.signal),
    );
    stop.abort();
    release.resolve();
    expect((await first).isError).toBe(false);
    expect(await second).toEqual({ text: "Stopped by the user.", isError: true });
    expect(emit).toHaveBeenCalledTimes(1);
  });
  it("doesn't execute a queued write in the next turn", async () => {
    const emit = vi.fn();
    let requestId = "first";
    const caller = { mode: () => "full-access" as const, turn: () => ({ requestId, emit }) };
    const release = gate();
    state.wait = release.promise;
    const first = Effect.runPromise(runAgentTool(caller, "save_draft", { subject: "First" }));
    const second = Effect.runPromise(runAgentTool(caller, "save_draft", { subject: "Second" }));
    requestId = "next";
    release.resolve();
    expect((await first).isError).toBe(false);
    expect(await second).toEqual({ text: "Stopped by the user.", isError: true });
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][0].requestId).toBe("first");
  });
});

beforeEach(installMailTools);
