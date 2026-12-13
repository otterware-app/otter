import { describe, expect, it, vi } from "vite-plus/test";
import { bindAccountEvents } from "../runtime/account-copy.ts";
import { gate } from "./gate.ts";
import type { ChatEvent } from "../agents/types.ts";

const files = vi.hoisted(() => new Map<string, unknown>());

vi.mock("../runtime/logger.ts", () => ({ logger: { info: vi.fn() } }));
vi.mock("../runtime/platform.ts", () => {
  const host = { browser: { run: async () => "ok" } };
  return { platform: () => host };
});
vi.mock("../runtime/json-file.ts", () => ({
  readJson: async (name: string) => structuredClone(files.get(name) ?? null),
  writeJson: async (name: string, value: unknown) => void files.set(name, structuredClone(value)),
}));

const { runAgentTool, answerToolApproval } = await import("../agents/tools/index.ts");
const { setTurnChat } = await import("../agents/turn-chats.ts");

/** A caller (a fresh one is what a restart leaves) in `chatId` that answers every approval with `answer`. */
function inChat(chatId: string, answer: "session" | "deny", mode = "approval-required") {
  const asked: string[] = [];
  const requestId = crypto.randomUUID();
  setTurnChat(requestId, chatId);
  const emit = (event: ChatEvent) => {
    if (event.type !== "approval") return;
    asked.push(event.approval.title);
    answerToolApproval(event.approval.id, answer);
  };
  return {
    asked,
    caller: {
      mode: async () => mode as "approval-required" | "full-access",
      turn: () => ({ requestId, emit }),
    },
  };
}

describe("tool approvals", () => {
  it("allows the whole browser for a chat, after a restart too, and only for that chat", async () => {
    const first = inChat("chat-1", "session");
    await runAgentTool(first.caller, "browser_click", { tabId: 1, ref: "s1" });
    await runAgentTool(first.caller, "browser_type", { tabId: 1, text: "hi" });
    expect(first.asked).toEqual(["Click in a page"]);

    const restarted = inChat("chat-1", "deny");
    const result = await runAgentTool(restarted.caller, "browser_navigate", {
      tabId: 1,
      url: "https://example.com",
    });
    expect(result.isError).toBe(false);
    expect(restarted.asked).toEqual([]);

    const other = inChat("chat-2", "deny");
    expect((await runAgentTool(other.caller, "browser_open", { url: "https://a.b" })).isError).toBe(
      true,
    );
    expect(other.asked).toEqual(["Open a page"]);
  });

  it("keeps what two chats allow at once", async () => {
    const [a, b] = [inChat("chat-4", "session"), inChat("chat-5", "session")];
    await Promise.all([
      runAgentTool(a.caller, "browser_open", { url: "https://a.b" }),
      runAgentTool(b.caller, "browser_open", { url: "https://a.b" }),
    ]);
    for (const chatId of ["chat-4", "chat-5"]) {
      const again = inChat(chatId, "deny");
      expect(
        (await runAgentTool(again.caller, "browser_open", { url: "https://a.b" })).isError,
      ).toBe(false);
    }
  });

  it("asks nothing in full access", async () => {
    const chat = inChat("chat-3", "deny", "full-access");
    expect((await runAgentTool(chat.caller, "browser_open", { url: "https://a.b" })).isError).toBe(
      false,
    );
    expect(chat.asked).toEqual([]);
  });
});

it("remembers a chat's permissions only for the same account copy", async () => {
  const request = { url: "https://example.test" };
  bindAccountEvents("first");
  const a = inChat("shared", "session");
  await runAgentTool(a.caller, "browser_open", request);
  expect(a.asked).toHaveLength(1);
  bindAccountEvents("second");
  const b = inChat("shared", "deny");
  expect((await runAgentTool(b.caller, "browser_open", request)).isError).toBe(true);
  expect(b.asked).toHaveLength(1);
  bindAccountEvents("first");
  const again = inChat("shared", "deny");
  expect((await runAgentTool(again.caller, "browser_open", request)).isError).toBe(false);
  expect(again.asked).toEqual([]);
  bindAccountEvents();
});

it("drops a queued change and a pending permission check when the login changes", async () => {
  bindAccountEvents("first");
  const { caller, asked } = inChat("outgoing", "session");
  const reading = gate();
  const finish = gate();
  caller.mode = async () => {
    reading.resolve();
    await finish.promise;
    return "approval-required";
  };
  const request = { url: "https://example.test" };
  const check = runAgentTool(caller, "browser_open", request);
  await reading.promise;
  const queued = runAgentTool(caller, "browser_open", request);
  bindAccountEvents("second");
  finish.resolve();
  const results = await Promise.all([check, queued]);
  expect(results.every(({ isError }) => isError)).toBe(true);
  expect(asked).toEqual([]);
  bindAccountEvents();
});
