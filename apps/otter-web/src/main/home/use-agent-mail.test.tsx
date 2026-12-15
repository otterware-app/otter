// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { useChats } from "@otter/extension-agents/client/chat-store";
import type { MessageSummary } from "@otter/extension-mail/client/types";
import { useAgentMail } from "./use-agent-mail";

const profile = vi.hoisted(() => ({
  userId: "one",
  scopeKey: "first",
  copy: "first" as string | undefined,
  username: undefined as string | undefined,
}));
vi.mock("@otter/extension-mail/client/identity", () => ({ useMailIdentity: () => profile }));
vi.mock("@otter/extension-mail/client/search-profile", () => ({
  useMailSearchProfile: () => profile,
}));
vi.mock("@otter/extension-mail/client/hooks", () => ({
  useAccounts: () => ({
    data: [
      {
        id: "box",
        email: "one@example.test",
        imap: profile.username && {
          username: profile.username,
          imap: { host: "in.test", port: 993 },
          smtp: { host: "out.test", port: 587 },
        },
      },
    ],
  }),
  useMessage: (accountId: string | null, messageId: string | null) => ({
    data: accountId && messageId ? { ...row, id: messageId, subject: "Opened" } : null,
  }),
}));

const row: MessageSummary = {
  accountId: "box",
  id: "checked",
  threadId: "thread",
  subject: "Selected",
  fromEmail: "a@example.test",
  fromName: "",
  to: "",
  snippet: "",
  date: 1,
  unread: false,
  starred: false,
  labelIds: [],
  hasAttachments: false,
};
const quote = {
  text: "Private excerpt",
  account: "one@example.test",
  accountId: "box",
  threadId: "thread",
  subject: "Quoted",
  messageId: "message",
};
const current = {
  accountIds: ["box"],
  readerAccount: "box",
  selectedMessageId: "message",
  agentPanelOpen: true,
};

beforeEach(() => {
  Object.assign(profile, { userId: "one", scopeKey: "first", copy: "first", username: undefined });
  useChats.setState({ owner: { id: "first", userId: "one", legacy: false } });
});
afterEach(() => {
  cleanup();
  useChats.setState({ owner: null });
});

it("clears quotes and selected mail before another profile can see them, even with reused IDs", () => {
  const { result, rerender } = renderHook(useAgentMail, { initialProps: current });
  const old = result.current;
  act(() => old.onSelectionChange([row]));
  expect(result.current.context.attached?.name).toBe("Selected");
  act(() => old.onQuote(quote));
  expect(result.current.context.quote).toEqual(quote);
  act(() => {
    Object.assign(profile, { userId: "two", scopeKey: "second", copy: "second" });
    useChats.setState({ owner: { id: "second", userId: "two", legacy: false } });
  });
  expect(result.current.context.attached).toBeNull();
  act(() => {
    old.onSelectionChange([row]);
    old.onQuote(quote);
  });
  expect(result.current.context.attached).toBeNull();
  rerender({ ...current, selectedMessageId: "other" });
  expect(result.current.context.attached?.name).toBe("Opened");
  act(() => result.current.onQuote({ ...quote, text: "New quote" }));
  act(() => old.clearQuote());
  expect(result.current.context.quote?.text).toBe("New quote");
});

it("requires a fresh selection before attaching a reused IMAP row to the agent", () => {
  profile.username = "original";
  const { result, rerender } = renderHook(useAgentMail, { initialProps: current });
  expect(result.current.context.attached?.name).toBe("Opened");
  const old = result.current;
  act(() => old.onQuote(quote));
  Object.assign(profile, { username: "other", scopeKey: "other" });
  rerender(current);
  act(() => old.onQuote(quote));
  expect(result.current.context.quote).toBeNull();
  expect(result.current.context.attached).toBeNull();
  rerender({ ...current, selectedMessageId: "new" });
  expect(result.current.context.attached?.name).toBe("Opened");
});

it("keeps context through ordinary rerenders, but clears it on expiry and same-copy sign-in", () => {
  const { result, rerender } = renderHook(useAgentMail, { initialProps: current });
  const first = result.current;
  act(() => {
    first.onSelectionChange([row]);
    first.onQuote(quote);
  });
  rerender({ ...current, accountIds: ["box"] });
  expect(result.current.context.quote).toEqual(quote);
  rerender({ ...current, agentPanelOpen: false });
  expect(result.current.context.attached?.name).toBe("Selected");
  rerender(current);
  expect(result.current.context.quote).toBeNull();
  act(() => useChats.setState({ owner: null }));
  expect(result.current.context.attached).toBeNull();
  act(() => useChats.setState({ owner: { id: "first", userId: "one", legacy: false } }));
  act(() => first.onSelectionChange([row]));
  expect(result.current.context.attached).toBeNull();
});

it("rejects old mailbox callbacks after removal and re-addition", () => {
  const { result, rerender } = renderHook(useAgentMail, { initialProps: current });
  const old = result.current;
  act(() => {
    old.onSelectionChange([row]);
    old.onQuote(quote);
  });
  rerender({ ...current, accountIds: [] });
  expect(result.current.context.attached).toBeNull();
  rerender(current);
  act(() => {
    old.onQuote(quote);
    old.onSelectionChange([row]);
  });
  expect(result.current.context.quote).toBeNull();
  expect(result.current.context.attached?.name).toBe("Opened");
});

it("waits for chat and mail to agree on the same account copy after reconnecting", () => {
  const { result, rerender } = renderHook(useAgentMail, { initialProps: current });
  act(() => result.current.onQuote(quote));
  Object.assign(profile, { scopeKey: "second", copy: "second" });
  rerender(current);
  expect(result.current.context.attached).toBeNull();
  act(() => {
    result.current.onSelectionChange([row]);
    result.current.onQuote(quote);
  });
  expect(result.current.context.attached).toBeNull();
  act(() => useChats.setState({ owner: { id: "second", userId: "one", legacy: false } }));
  expect(result.current.context.attached).toBeNull();
  rerender({ ...current, selectedMessageId: "new" });
  expect(result.current.context.attached?.name).toBe("Opened");
});

it("keeps context for a legacy owner until mail switches to a new copy", () => {
  profile.copy = undefined;
  useChats.setState({ owner: { id: "legacy:one", userId: "one", legacy: true } });
  const { result, rerender } = renderHook(useAgentMail, { initialProps: current });
  expect(result.current.context.attached?.name).toBe("Opened");
  Object.assign(profile, { scopeKey: "replacement", copy: "replacement" });
  rerender(current);
  expect(result.current.context.attached).toBeNull();
});

it("targets the active composer instead of the selected inbox item or an old quote", () => {
  const { result, rerender } = renderHook(useAgentMail, { initialProps: current });
  act(() => {
    result.current.onSelectionChange([row]);
    result.current.onQuote(quote);
    result.current.setComposer({});
  });
  expect(result.current.context.attached).toBeNull();
  act(() => result.current.setComposer({ accountId: "box", messageId: "editing" }));
  expect(result.current.context.attached?.context.conversations[0]?.messageIds).toEqual([
    "editing",
  ]);
  rerender({ ...current, agentPanelOpen: false });
  expect(result.current.context.attached?.context.conversations[0]?.messageIds).toEqual([
    "editing",
  ]);
  act(() => result.current.setComposer(undefined));
  expect(result.current.context.attached?.name).toBe("Selected");
});
