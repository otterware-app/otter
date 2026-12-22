import { installMailTools } from "./mail-tools.ts";
import * as Effect from "effect/Effect";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { updateVisibility } from "@otter/extension-mail/core/visibility";
import type { MessageDetail } from "@otter/contracts/mail-model";

const state = vi.hoisted(() => ({
  status: "sent",
  sent: [] as Record<string, unknown>[],
  deletions: 0,
  saved: [] as Record<string, unknown>[],
  messages: [] as MessageDetail[],
}));

const detail = (id: string, patch: Partial<MessageDetail> = {}): MessageDetail => ({
  id,
  threadId: "thread-1",
  fromName: "Ticket",
  fromEmail: "noreply@desk.example",
  to: "me@home.example",
  subject: "Your request",
  snippet: "",
  date: 1_000,
  unread: false,
  starred: false,
  labelIds: ["INBOX"],
  hasAttachments: false,
  bodyHtml: null,
  bodyText: "Hello",
  attachments: [],
  ...patch,
});

vi.mock("@otter/runtime/logger", () => ({ logger: { info: vi.fn() } }));

vi.mock("@otter/runtime/connections/account-view", () => ({
  accountViews: () =>
    Effect.succeed([{ id: "home", email: "me@home.example", sendAs: ["alias@home.example"] }]),
}));

vi.mock("@otter/extension-mail/core/operations/mail", () => ({
  mail: {
    listLabels: () => Effect.succeed([]),
    getThread: () => Effect.succeed(state.messages),
    getMessage: ({ messageId }: { messageId: string }) =>
      Effect.succeed(state.messages.find((m) => m.id === messageId)),
    getDraftForMessage: ({ messageId }: { messageId: string }) =>
      Effect.succeed({ draftId: "draft-of-" + messageId }),
    saveDraft: (args: Record<string, unknown>) =>
      Effect.sync(() => {
        state.saved.push(args);
        return { draftId: "draft-1", threadId: "thread-1" };
      }),
    sendMessage: (args: Record<string, unknown>) =>
      Effect.sync(() => {
        state.sent.push(args);
        return { status: state.status };
      }),
    deleteDraft: () =>
      Effect.sync(() => {
        state.deletions++;
      }),
  },
}));

vi.mock("@otter/extension-mail/core/storage/mail-store", () => ({
  getThreadMessages: () => Effect.sync(() => state.messages),
}));

const { runAgentTool } = await import("@otter/extension-agents/core/tools/index");

const caller = {
  mode: () => "full-access" as const,
  turn: () => ({ requestId: "run-1", emit: () => {} }),
};

beforeEach(() => {
  state.saved = [];
  state.sent = [];
  state.deletions = 0;
  state.status = "sent";
  state.messages = [];
});

it("keeps a turned-off mailbox out of explicitly addressed tool calls", async () => {
  updateVisibility(JSON.stringify({ off: ["home"] }));
  try {
    const result = await Effect.runPromise(
      runAgentTool(caller, "save_draft", {
        account: "me@home.example",
        subject: "Private",
      }),
    );
    expect(result).toMatchObject({ isError: true, text: expect.stringContaining("No mailbox") });
    expect(state.saved).toEqual([]);
  } finally {
    updateVisibility(undefined);
  }
});

it("replies where the sender's Reply-To asks", async () => {
  state.messages = [
    detail("asked", { replyTo: "Help desk <help@desk.example>", cc: "Sam <sam@home.example>" }),
  ];
  await Effect.runPromise(runAgentTool(caller, "save_draft", { replyTo: "asked", body: "Thanks" }));
  await Effect.runPromise(
    runAgentTool(caller, "save_draft", { replyTo: "asked", replyAll: true, body: "Thanks" }),
  );
  expect(state.saved.map(({ to, cc }) => ({ to, cc }))).toEqual([
    { to: "Help desk <help@desk.example>", cc: undefined },
    { to: "Help desk <help@desk.example>", cc: "Sam <sam@home.example>" },
  ]);
});

it("drafts and sends a reply with the address the original reached and excludes both own addresses", async () => {
  state.messages = [
    detail("asked", {
      to: "Alias <ALIAS@home.example>, Me <me@home.example>",
      replyTo: '"Rose, Julian" <julian@example.com>',
      cc: "Sam <sam@home.example>, Alias <alias@home.example>",
    }),
  ];
  const args = { replyTo: "asked", replyAll: true, body: "Thanks" };
  await Effect.runPromise(runAgentTool(caller, "save_draft", args));
  await Effect.runPromise(runAgentTool(caller, "send_email", args));
  const expected = {
    from: "alias@home.example",
    to: '"Rose, Julian" <julian@example.com>',
    cc: "Sam <sam@home.example>",
  };
  expect(state.saved[0]).toMatchObject(expected);
  expect(state.sent[0]).toMatchObject(expected);
});

it("replies to the original recipients of mail sent from an alias", async () => {
  state.messages = [
    detail("own", { fromEmail: "Alias@home.example", to: "Friend <friend@example.com>" }),
  ];
  await Effect.runPromise(runAgentTool(caller, "save_draft", { replyTo: "own", body: "Update" }));
  expect(state.saved[0]).toMatchObject({
    from: "alias@home.example",
    to: "Friend <friend@example.com>",
  });
});

it("leaves a draft discarded to Trash out of the conversation", async () => {
  state.messages = [
    detail("asked"),
    detail("discarded", { labelIds: ["DRAFT", "TRASH"] }),
    detail("pending", { labelIds: ["DRAFT"] }),
  ];
  const result = await Effect.runPromise(
    runAgentTool(caller, "get_thread", { threadId: "thread-1" }),
  );
  const text = JSON.stringify(result);
  expect(text).not.toContain("discarded");
  expect(text).toContain("draft-of-pending");
});

it.each(["pending", "uncertain", "sent"])(
  "reports a %s send and lets Mail own the draft",
  async (status) => {
    state.status = status;
    const result = await Effect.runPromise(
      runAgentTool(caller, "send_email", {
        draftId: "draft-1",
        to: "team@home.example",
        subject: "News",
        body: "Thanks",
      }),
    );
    expect(result.isError).toBeFalsy();
    const reply = JSON.parse(result.text);
    if (status === "sent") expect(reply.sent).toBe(true);
    else {
      expect(reply.status).toBe(status);
      expect(reply.sent).toBeUndefined();
    }
    expect(state.sent).toHaveLength(1);
    expect(state.sent[0]).toMatchObject({ draftId: "draft-1" });
    expect(state.deletions).toBe(0);
  },
);

beforeEach(installMailTools);
