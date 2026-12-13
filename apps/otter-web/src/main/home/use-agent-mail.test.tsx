// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { useChats } from "@otter/client/agents/chat-store";
import type { MessageSummary } from "@otter/client/mail/types";
import { useAgentMail } from "./use-agent-mail";

const profile = vi.hoisted(() => ({ userId: "one", scopeKey: "first" }));
vi.mock("@otter/client/mail/search-profile", () => ({ useMailSearchProfile: () => profile }));
vi.mock("@otter/client/mail/hooks", () => ({
  useAccounts: () => ({ data: [{ id: "box", email: "one@example.test" }] }),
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
  chatWindowOpen: true,
};

beforeEach(() => {
  Object.assign(profile, { userId: "one", scopeKey: "first" });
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
    Object.assign(profile, { userId: "two", scopeKey: "second" });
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

it("keeps context through ordinary rerenders, but clears it on expiry and same-copy sign-in", () => {
  const { result, rerender } = renderHook(useAgentMail, { initialProps: current });
  const first = result.current;
  act(() => {
    first.onSelectionChange([row]);
    first.onQuote(quote);
  });
  rerender({ ...current, accountIds: ["box"] });
  expect(result.current.context.quote).toEqual(quote);
  rerender({ ...current, chatWindowOpen: false });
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
