import { beforeEach, afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { ChatEvent } from "@otter/core/extension-kit";

const fixture = vi.hoisted(() => ({
  claude: [] as unknown[],
  close: vi.fn(),
  revoke: vi.fn(),
  ask: vi.fn(),
  started: vi.fn(),
}));
vi.mock("@otter/core/extension-kit", async (original) => ({
  ...(await original<typeof import("@otter/core/extension-kit")>()),
  dataUrl: vi.fn(),
}));
vi.mock("@otter/otter-desktop/extension-kit", () => ({
  AGENT_INSTRUCTIONS: "",
  MCP_SERVER_NAME: "otter",
  agentWorkspace: async () => "/workspace",
  attachmentsDir: async () => "/attachments",
  ensureShellPath: async () => {},
  logger: { info: vi.fn() },
  readAgentFile: vi.fn(),
  toolAccess: async () => ({ url: "https://tools.test", headers: {}, revoke: fixture.revoke }),
  withAttachmentPaths: (text: string) => text,
}));
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  deleteSession: vi.fn(),
  getSessionMessages: vi.fn(),
  listSessions: vi.fn(),
  query: ({
    prompt,
    options,
  }: {
    prompt: AsyncIterable<unknown>;
    options: { canUseTool: unknown };
  }) => {
    fixture.started();
    return {
      async *[Symbol.asyncIterator]() {
        for await (const _message of prompt) {
          await fixture.ask(options.canUseTool);
          for (const event of fixture.claude) yield event;
        }
      },
      close: fixture.close,
    };
  },
}));
const { createClaude } = await import("./claude.ts");
const { CLAUDE_DEFAULTS } = await import("./settings.ts");
const settings = CLAUDE_DEFAULTS;
let claudeProvider: ReturnType<typeof createClaude>;
beforeEach(() => {
  vi.clearAllMocks();
  fixture.claude = [];
  claudeProvider = createClaude();
});
afterEach(() => {
  claudeProvider.shutdown();
  vi.useRealTimers();
});

function text(events: ChatEvent[]): string[] {
  const messages = new Map<string, string>();
  for (const event of events) {
    if (event.type === "delta")
      messages.set(event.id!, (messages.get(event.id!) ?? "") + event.text);
    else if (event.type === "text") messages.set(event.id, event.text);
  }
  return [...messages.values()].filter(Boolean);
}

describe("Claude transcripts", () => {
  it("keeps Claude's streamed preamble and later complete text blocks", async () => {
    fixture.claude = [
      { type: "stream_event", event: { type: "message_start" } },
      {
        type: "stream_event",
        event: { type: "content_block_delta", delta: { type: "text_delta", text: "I'll check." } },
      },
      {
        type: "assistant",
        message: {
          content: [
            { type: "text", text: "I'll check." },
            { type: "tool_use", id: "tool", name: "Bash", input: { command: "pwd" } },
          ],
        },
      },
      {
        type: "user",
        message: { content: [{ type: "tool_result", tool_use_id: "tool", content: "/workspace" }] },
      },
      {
        type: "assistant",
        message: {
          content: [
            { type: "thinking", thinking: "private" },
            { type: "text", text: "Done." },
            { type: "text", text: "\n[View screenshot](/tmp/image.png)" },
          ],
        },
      },
      { type: "result", subtype: "success" },
    ];
    const events: ChatEvent[] = [];
    await claudeProvider.sendTurn({ requestId: "claude", input: "Check" }, settings, (event) =>
      events.push(event),
    );
    expect(text(events)).toEqual(["I'll check.", "Done.\n[View screenshot](/tmp/image.png)"]);
    expect(events.filter((event) => event.type === "tool")).toHaveLength(1);
    expect(events.at(-1)?.type).toBe("done");
  });
});

it("resolves a pending approval when the session is cancelled", async () => {
  let answer!: Promise<{ behavior: string }>;
  const events: ChatEvent[] = [];
  fixture.ask.mockImplementationOnce((canUseTool) => {
    answer = canUseTool(
      "Edit",
      { file_path: "a.txt" },
      { toolUseID: "edit", signal: new AbortController().signal },
    );
    return answer;
  });
  const result = claudeProvider.sendTurn(
    { requestId: "waiting", input: "Edit" },
    { ...settings, runtimeMode: "approval-required" },
    (event) => events.push(event),
  );
  await vi.waitFor(() => expect(events.some((event) => event.type === "approval")).toBe(true));
  await claudeProvider.cancel("waiting");
  await result;
  await expect(answer).resolves.toMatchObject({ behavior: "deny" });
  expect(fixture.close).toHaveBeenCalledOnce();
  expect(fixture.revoke).toHaveBeenCalledOnce();
  expect(events.filter((event) => event.type === "error")).toEqual([
    { type: "error", requestId: "waiting", message: "cancelled" },
  ]);
});

it("releases the tool grant when the SDK fails to open", async () => {
  fixture.started.mockImplementationOnce(() => {
    throw new Error("failed");
  });
  const events: ChatEvent[] = [];
  await claudeProvider.sendTurn({ requestId: "failed", input: "Check" }, settings, (event) =>
    events.push(event),
  );
  expect(fixture.revoke).toHaveBeenCalledOnce();
  expect(events.at(-1)?.type).toBe("error");
});

it("closes a live query once and cancels its idle timeout", async () => {
  vi.useFakeTimers();
  fixture.claude = [{ type: "result", subtype: "success" }];
  await claudeProvider.sendTurn({ requestId: "read", input: "Read" }, settings, () => {});
  claudeProvider.shutdown();
  await vi.advanceTimersByTimeAsync(16 * 60_000);
  expect(fixture.revoke).toHaveBeenCalledOnce();
  expect(fixture.close).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
