// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { useChatTabMessage } from "../../client/chat-files.ts";
import { useChats } from "../../client/chat-store.ts";
import { mailApi } from "@otter/extension-mail/client/api";
import { queryKeys } from "@otter/extension-mail/client/query-keys";
import type { MailAccount, MessageSummary } from "@otter/extension-mail/client/types";
import type { ChatTabRef } from "@otter/contracts/chats";

const identity = vi.hoisted(() => ({ userId: "user", copy: "copy" }));
vi.mock("@otter/extension-mail/client/identity", () => ({
  useMailIdentity: () => identity,
  mailIdentity: { read: () => identity },
}));
vi.mock("@otter/client/bridge", async (original) => ({
  ...(await original<typeof import("@otter/client/bridge")>()),
  listen: () => () => {},
}));

const mailbox = (username: string): MailAccount => ({
  id: "shared",
  email: "shared@example.test",
  name: "Shared",
  provider: "imap",
  imap: {
    username,
    imap: { host: "in.test", port: 993, security: "tls" },
    smtp: { host: "out.test", port: 587, security: "starttls" },
  },
});
const thread = { kind: "thread", accountId: "shared", id: "conversation" } as const;
const draft = { ...thread, kind: "draft" } as const;
const message: MessageSummary = {
  id: "identical-id",
  threadId: "conversation",
  subject: "Example",
  fromName: "Sender",
  fromEmail: "sender@example.test",
  to: "me@example.test",
  snippet: "",
  date: 1,
  unread: false,
  starred: false,
  labelIds: [],
  hasAttachments: false,
};
const messages = [message];
let client: QueryClient;
const replace = (username: string) =>
  act(() => {
    client.setQueryData(queryKeys.accounts(), [mailbox(username)]);
  });
function openTab(ref: ChatTabRef) {
  return renderHook((tab: ChatTabRef | undefined) => useChatTabMessage(tab, "chat"), {
    initialProps: ref as ChatTabRef | undefined,
    wrapper: ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}
beforeEach(() => {
  identity.copy = "copy";
  useChats.setState({ owner: { id: "copy", userId: "user", legacy: false } });
  client = new QueryClient();
  replace("first");
});
afterEach(() => {
  cleanup();
  client.clear();
  useChats.setState({ owner: null });
  vi.restoreAllMocks();
});

it("drops a mail tab and its agent context on IMAP replacement until a fresh selection", async () => {
  const read = vi.spyOn(mailApi, "getThread").mockResolvedValue(messages);
  const { result, rerender } = openTab(thread);
  await waitFor(() => expect(result.current.data).toBe("identical-id"));
  replace("second");
  await waitFor(() => expect(result.current.error?.message).toMatch(/mailbox changed/i));
  expect(result.current.data).toBeUndefined();
  expect(read).toHaveBeenCalledOnce();
  rerender(undefined);
  rerender(thread);
  await waitFor(() => expect(result.current.data).toBe("identical-id"));
  expect(read).toHaveBeenCalledTimes(2);
});

it.each(["close", "replace"])(
  "drops a draft version arriving after a tab or mailbox change (%s)",
  async (change) => {
    let release!: (version: { messageId: string }) => void;
    const held = new Promise<{ messageId: string }>((resolve) => {
      release = resolve;
    });
    const read = vi.spyOn(mailApi, "getDraftVersion").mockReturnValue(held);
    const load = vi.spyOn(mailApi, "loadDraftVersion").mockResolvedValue({
      ...message,
      bodyHtml: null,
      bodyText: "Draft",
      attachments: [],
    });
    const { result, rerender } = openTab(draft);
    await waitFor(() => expect(read).toHaveBeenCalledOnce());
    if (change === "close") rerender(undefined);
    else replace("second");
    release({ messageId: "identical-id" });
    await held;
    expect(load).not.toHaveBeenCalled();
    if (change === "replace")
      await waitFor(() => expect(result.current.error?.message).toMatch(/mailbox changed/i));
    expect(result.current.data).toBeUndefined();
    rerender(undefined);
    rerender(draft);
    await waitFor(() => expect(result.current.data).toBe(message.id));
    expect(load).toHaveBeenCalledExactlyOnceWith("shared", "conversation", message.id);
  },
);

it("waits for the chat and mail account copies to match on startup", async () => {
  identity.copy = "previous";
  const read = vi.spyOn(mailApi, "getThread").mockResolvedValue(messages);
  const { result, rerender } = openTab(thread);
  expect(read).not.toHaveBeenCalled();
  replace("current");
  identity.copy = "copy";
  rerender(thread);
  await waitFor(() => expect(result.current.data).toBe("identical-id"));
  replace("current");
  rerender({ ...thread });
  expect(read).toHaveBeenCalledOnce();
  identity.copy = "other";
  rerender(thread);
  expect(result.current.data).toBeUndefined();
});
