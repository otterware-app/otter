import * as Effect from "effect/Effect";
import { attempt } from "@otter/core/extension-kit";
import { beforeEach, afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { ChatEvent } from "@otter/core/extension-kit";

const fixture = vi.hoisted(() => ({
  codex: [] as { method: string; params: Record<string, unknown> }[],
  readAccount: vi.fn(),
  killed: vi.fn(),
}));
vi.mock("@otter/core/extension-kit", async (original) => ({
  ...(await original<typeof import("@otter/core/extension-kit")>()),
  dataUrl: vi.fn(),
}));
vi.mock("@otter/otter-desktop/extension-kit", () => ({
  AGENT_INSTRUCTIONS: "",
  MCP_SERVER_NAME: "otter",
  agentWorkspace: Effect.succeed("/workspace"),
  attachmentsDir: Effect.succeed("/attachments"),
  ensureShellPath: () => Effect.void,
  logger: { info: vi.fn() },
  readAgentFile: vi.fn(),
  toolAccess: () => Effect.succeed({ url: "https://tools.test", headers: {}, revoke: () => {} }),
  withAttachmentPaths: (text: string) => text,
}));
vi.mock("./codex-app-server.ts", () => ({
  CodexSpawnError: class extends Error {},
  CodexAppServer: class {
    alive = true;
    onNotification?: (event: unknown) => void;
    static start() {
      return Effect.acquireRelease(
        Effect.sync(() => new this()),
        (server) => Effect.sync(() => server.kill()),
      );
    }
    request(method: string) {
      return attempt(async () => {
        if (method === "account/read") return fixture.readAccount(this);
        if (method === "model/list") return { data: [], nextCursor: null };
        if (method === "thread/start") return { thread: { id: "thread" } };
        if (method === "turn/start") {
          for (const event of fixture.codex) this.onNotification?.(event);
          return { turn: { id: "turn" } };
        }
        return {};
      });
    }
    kill() {
      fixture.killed();
      this.alive = false;
    }
  },
}));

const { createCodex } = await import("./codex.ts");
const { CODEX_DEFAULTS } = await import("./settings.ts");
const settings = CODEX_DEFAULTS;
let codexProvider: ReturnType<typeof createCodex>;
beforeEach(() => {
  fixture.readAccount.mockReset();
  fixture.killed.mockReset();
  codexProvider = createCodex();
});
afterEach(() => codexProvider.shutdown());

describe("Codex status", () => {
  it("retries a failed workspace routing lookup on the same server", async () => {
    fixture.readAccount
      .mockRejectedValueOnce(new Error("workspace routing discovery failed"))
      .mockResolvedValueOnce({ account: { type: "chatgpt" }, requiresOpenaiAuth: true });

    await expect(Effect.runPromise(codexProvider.checkStatus(settings))).resolves.toMatchObject({
      status: "ready",
      auth: { status: "authenticated" },
    });
    expect(fixture.readAccount).toHaveBeenCalledTimes(2);
    expect(fixture.readAccount.mock.calls[0][0]).toBe(fixture.readAccount.mock.calls[1][0]);
  });

  it("is a warning, not an error, when the workspace routing lookup fails again", async () => {
    fixture.readAccount.mockRejectedValue(new Error("workspace routing discovery failed"));

    await expect(Effect.runPromise(codexProvider.checkStatus(settings))).resolves.toMatchObject({
      installed: true,
      status: "warning",
      auth: { status: "unknown" },
      message: expect.stringMatching(/couldn't reach ChatGPT/),
    });
    expect(fixture.readAccount).toHaveBeenCalledTimes(2);
  });

  it("asks to log in again when Codex's refresh token was revoked", async () => {
    fixture.readAccount.mockRejectedValue(
      new Error(
        "Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again.",
      ),
    );

    await expect(Effect.runPromise(codexProvider.checkStatus(settings))).resolves.toMatchObject({
      status: "error",
      auth: { status: "unauthenticated" },
      message: expect.stringMatching(/codex login/),
    });
  });

  it.each([
    "workspace routing discovery unauthorized (401)",
    "Your access token could not be refreshed because the service was unavailable.",
  ])("reports a different probe failure (%s)", async (reason) => {
    fixture.readAccount.mockRejectedValue(new Error(reason));

    await expect(Effect.runPromise(codexProvider.checkStatus(settings))).resolves.toMatchObject({
      installed: true,
      status: "error",
      auth: { status: "unknown" },
      message: `Codex app-server probe failed: ${reason}`,
    });
    expect(fixture.readAccount).toHaveBeenCalledTimes(1);
  });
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

describe("Codex transcripts", () => {
  it("keeps Codex commentary when a later message is delivered without deltas", async () => {
    fixture.codex = [
      {
        method: "item/started",
        params: { item: { type: "agentMessage", id: "intro", phase: "commentary" } },
      },
      { method: "item/agentMessage/delta", params: { delta: "I'll check.", itemId: "intro" } },
      {
        method: "item/completed",
        params: { item: { type: "agentMessage", id: "intro", text: "I'll check." } },
      },
      {
        method: "item/started",
        params: { item: { type: "commandExecution", id: "tool", command: "pwd" } },
      },
      {
        method: "item/completed",
        params: {
          item: {
            type: "commandExecution",
            id: "tool",
            command: "pwd",
            aggregatedOutput: "/workspace",
          },
        },
      },
      { method: "item/started", params: { item: { type: "agentMessage", id: "answer" } } },
      {
        method: "item/completed",
        params: {
          item: {
            type: "agentMessage",
            id: "answer",
            text: "Done.\n[View screenshot](/tmp/image.png)",
          },
        },
      },
      { method: "turn/completed", params: { turn: { id: "turn", status: "completed" } } },
    ];
    const events: ChatEvent[] = [];
    await Effect.runPromise(
      codexProvider.sendTurn({ requestId: "codex", input: "Check" }, settings, (event) =>
        events.push(event),
      ),
    );
    expect(text(events)).toEqual(["I'll check.", "Done.\n[View screenshot](/tmp/image.png)"]);
    expect(events.at(-1)?.type).toBe("done");
  });
});

it("closes the process after an interrupted turn instead of keeping it idle", async () => {
  fixture.codex = [
    { method: "turn/completed", params: { turn: { id: "turn", status: "interrupted" } } },
  ];
  const events: ChatEvent[] = [];
  await Effect.runPromise(
    codexProvider.sendTurn({ requestId: "stopped", input: "Check" }, settings, (event) =>
      events.push(event),
    ),
  );
  expect(events.at(-1)).toMatchObject({ type: "error", message: "cancelled" });
  expect(fixture.killed).toHaveBeenCalledOnce();
});

it("ends a turn once when another completion arrives before turn/start replies", async () => {
  const end = { method: "turn/completed", params: { turn: { id: "turn", status: "completed" } } };
  fixture.codex = [end, end];
  const events: ChatEvent[] = [];
  await Effect.runPromise(
    codexProvider.sendTurn({ requestId: "once", input: "Check" }, settings, (event) =>
      events.push(event),
    ),
  );
  expect(events.filter((event) => event.type === "done" || event.type === "error")).toEqual([
    { requestId: "once", type: "done", responseId: null },
  ]);
});
