import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { QueryClient } from "@tanstack/react-query";
import { queryKeys } from "@otter/client/mail/query-keys";
import { mailboxPrincipal } from "@otter/contracts/mail";
import { followOtterAccount } from "@otter/client/otter-account";
import { mailIdentity } from "@otter/client/mail/identity";
import { clearUndo, takeUndo } from "@otter/client/mail/undo";
import { toast } from "@otter/ui/components/toast";
import type { SendResult } from "@otter/contracts/mail-operations";
import { sendWithUndo, setDraftOpener, UNDO_SEND_MS } from "./undo-send";

vi.mock("@otter/client/otter-account", () => ({ followOtterAccount: vi.fn() }));
vi.mock("@otter/client/usage", () => ({ track: vi.fn() }));
vi.mock("@otter/ui/components/toast", () => ({
  toast: { loading: vi.fn(() => "toast"), info: vi.fn(), close: vi.fn(), update: vi.fn() },
}));
const open = vi.fn();
const reader = vi.fn(async () => ({ accountId: "mail", messageId: "message" }));
const send = vi.fn<() => Promise<SendResult>>();
let stop: () => void;
let change: Parameters<typeof followOtterAccount>[0];
const account = (id: string, copy = id) =>
  change({
    user: { id, email: id + "@example.test", name: null, picture: null },
    accountDataId: copy,
    realtime: "live",
  });
const begin = () => sendWithUndo({ subject: "Local draft", send, savedDraft: reader });

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(followOtterAccount).mockImplementation((callback) => {
    change = callback;
    return () => {};
  });
  const release = mailIdentity.subscribe(() => {});
  const close = setDraftOpener(open);
  stop = () => {
    release();
    close();
  };
  account("alice");
  send.mockResolvedValue({ status: "sent" });
});

afterEach(() => {
  stop();
  clearUndo();
  vi.useRealTimers();
  vi.clearAllMocks();
  expect(mailIdentity.read()).toBeNull();
});

it("retires the undo action and pending submission on a sign-in change", async () => {
  begin();
  account("bob");
  await vi.advanceTimersByTimeAsync(UNDO_SEND_MS);
  expect(send).not.toHaveBeenCalled();
  expect(takeUndo()).toBeNull();
  expect(toast.close).toHaveBeenCalledWith("toast");
});

it("retires a held send even if the original IMAP login returns before the timer expires", async () => {
  const client = new QueryClient();
  const mailbox = {
    id: "mail",
    name: "Me",
    email: "shared@example.test",
    imap: {
      username: "original",
      imap: { host: "in.example.test", port: 993, security: "tls" as const },
      smtp: { host: "out.example.test", port: 587, security: "starttls" as const },
    },
  };
  client.setQueryData(queryKeys.accounts(), [mailbox]);
  sendWithUndo({
    subject: "Held message",
    send,
    savedDraft: reader,
    mailbox: { client, id: mailbox.id, principal: mailboxPrincipal(mailbox)! },
  });
  client.setQueryData(queryKeys.accounts(), [{ ...mailbox, name: "Renamed" }]);
  expect(toast.close).not.toHaveBeenCalled();
  client.setQueryData(queryKeys.accounts(), [
    { ...mailbox, imap: { ...mailbox.imap, username: "new" } },
  ]);
  client.setQueryData(queryKeys.accounts(), [mailbox]);
  await vi.advanceTimersByTimeAsync(UNDO_SEND_MS);
  expect(send).not.toHaveBeenCalled();
  expect(takeUndo()).toBeNull();
  expect(toast.close).toHaveBeenCalledOnce();
});

it("cannot open a prior user's draft if the account changed during undo", async () => {
  begin();
  const undo = takeUndo();
  if (undo?.kind !== "callback") throw new Error("Missing Undo");
  undo.run();
  account("bob");
  await vi.advanceTimersByTimeAsync(UNDO_SEND_MS);
  expect(reader).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
  expect(toast.info).not.toHaveBeenCalled();
});

it("filters late failure notices and draft lookups after a copy replacement", async () => {
  send.mockImplementationOnce(async () => {
    account("alice", "replacement");
    throw new Error("refused");
  });
  begin();
  await vi.advanceTimersByTimeAsync(UNDO_SEND_MS);
  expect(reader).not.toHaveBeenCalled();
  expect(toast.update).toHaveBeenCalledTimes(1);
});

it("submits once despite a connection update for the same owner", async () => {
  begin();
  await vi.advanceTimersByTimeAsync(UNDO_SEND_MS - 1);
  account("alice");
  expect(send).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(UNDO_SEND_MS + 1);
  expect(send).toHaveBeenCalledOnce();
  expect(takeUndo()).toBeNull();
  expect(toast.update).toHaveBeenLastCalledWith("toast", "success", "Sent", {
    description: "Local draft",
  });
});
