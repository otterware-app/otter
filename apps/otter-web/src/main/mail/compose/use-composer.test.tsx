// @vitest-environment jsdom
import type { PropsWithChildren } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { mailApi } from "@otter/client/mail/api";
import { setHost } from "@otter/client/host";
import type { MessageDetail } from "@otter/client/mail/types";
import { useComposeFields } from "./use-compose-fields";
import { useComposeFiles } from "./use-compose-files";
import { useComposer } from "./use-composer";
import { sendWithUndo } from "./undo-send";

vi.mock("./undo-send", () => ({ sendWithUndo: vi.fn() }));
vi.mock("./attachments", () => ({
  useComposeFileDrop: () => ({ isDragging: false, dropProps: {} }),
}));
vi.mock("@otter/ui/components/toast", () => ({
  toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn() },
}));

const mailbox = "mailbox";
const sender = { address: "own@example.test", unavailable: false };
const original = { to: "friend@example.test", body: "Original", subject: "Example" };
const saved = {
  kind: "draft" as const,
  ready: true,
  draftId: "draft",
  messageId: "message",
  revision: "v1",
  prune: vi.fn(),
};
const forward = {
  kind: "forward" as const,
  subject: "Fwd: Example",
  quote: () => "\n--- Quoted note ---",
};
const remote: MessageDetail = {
  id: "message",
  threadId: "thread",
  fromName: "Me",
  fromEmail: sender.address,
  to: "changed@example.test",
  subject: "Changed",
  date: 1,
  labelIds: ["DRAFT"],
  draftRevision: "v2",
  hasAttachments: true,
  bodyHtml: null,
  bodyText: "Changed",
  snippet: "",
  starred: false,
  unread: false,
  attachments: [{ id: "file", filename: "changed.txt", size: 5, mimeType: "text/plain" }],
};
const onClose = vi.fn();

function composer(origin: Parameters<typeof useComposer>[0]["origin"] = saved, loading = false) {
  const client = new QueryClient();
  return renderHook(
    ({ origin, loading }) => {
      const fields = useComposeFields(origin.kind === "draft" ? original : {});
      const attachments = useComposeFiles();
      const composer = useComposer({
        fields,
        sender,
        origin,
        accountId: mailbox,
        onClose,
        attachments: loading ? { ...attachments, files: null, disabled: true } : attachments,
      });
      return { fields, ...composer };
    },
    {
      initialProps: { origin, loading },
      wrapper: ({ children }: PropsWithChildren) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
}

let focus: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  setHost({
    storage: { get: () => null, set: () => {} },
    focused: () => true,
    onFocusChange(listener) {
      focus = listener;
      return () => {};
    },
    onLeave: () => () => {},
    notice: () => () => {},
    agentMark: () => undefined,
  });
  vi.spyOn(mailApi, "saveDraft").mockResolvedValue({
    draftId: "draft",
    messageId: "message",
    revision: "v3",
  });
  vi.spyOn(mailApi, "getDraftVersion").mockResolvedValue({ messageId: "message", revision: "v3" });
  vi.spyOn(mailApi, "sendMessage").mockResolvedValue({ status: "sent" });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("resets all addressed fields including blind copies when switching modes", () => {
  const { result } = renderHook(() => useComposeFields());
  act(() =>
    result.current.update({ to: "a@example.test", bcc: "extra@example.test", bccVisible: true }),
  );
  act(() => result.current.suggest({ to: "b@example.test" }, true));
  expect(result.current.recipients).toMatchObject({
    to: "b@example.test",
    bcc: "",
    bccVisible: false,
  });
});

it("revealing Cc does not pin the provisional From address over a late Reply-To", () => {
  const { result } = renderHook(() => useComposeFields());
  act(() => result.current.suggest({ to: "from@example.test" }, false));
  act(() => result.current.update({ ccVisible: true }));
  act(() => result.current.suggest({ to: "reply@example.test" }, false));
  expect(result.current.recipients).toMatchObject({ to: "reply@example.test", ccVisible: true });
  act(() => result.current.update({ to: "manual@example.test" }));
  act(() => result.current.suggest({ to: "next@example.test" }, false));
  expect(result.current.recipients.to).toBe("manual@example.test");
});

it("blocks delivery until the provider draft is identified and after it is gone", async () => {
  const { result, rerender } = composer({ ...saved, draftId: null, ready: false });
  expect(result.current.canSend).toBe(false);
  await act(() => result.current.send());
  rerender({ origin: saved, loading: false });
  expect(result.current.canSend).toBe(true);
  vi.mocked(mailApi.getDraftVersion).mockResolvedValue({ messageId: null });
  await act(async () => focus());
  expect(result.current.draft.remote?.kind).toBe("gone");
  expect(result.current.canSend).toBe(false);
  await act(() => result.current.send());
  expect(sendWithUndo).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

it("persists local bytes and recipient after Keep mine even if the snapshot was unchanged", async () => {
  const { result } = composer();
  vi.mocked(mailApi.getDraftVersion).mockResolvedValue({ messageId: "message", revision: "v2" });
  vi.spyOn(mailApi, "loadDraftVersion").mockResolvedValue(remote);
  await act(async () => focus());
  expect(result.current.draft.remote).toMatchObject({ kind: "conflict", failed: true });
  await act(async () => result.current.draft.keepMine());
  expect(mailApi.saveDraft).toHaveBeenCalledWith(
    expect.objectContaining({
      to: original.to,
      body: original.body,
      expectRevision: "v2",
      draftId: "draft",
    }),
  );
  await act(() => result.current.send());
  await vi.mocked(sendWithUndo).mock.calls[0]![0].send();
  expect(vi.mocked(mailApi.sendMessage).mock.calls[0]?.[0]).toMatchObject({
    to: original.to,
    body: original.body,
    draftId: "draft",
    expectRevision: "v3",
  });
});

it("keeps edits made before forward attachments finish for both Undo and closing", async () => {
  const { result, rerender, unmount } = composer(forward, true);
  act(() => {
    result.current.fields.update({ to: original.to });
    result.current.fields.setText("Typed while waiting");
  });
  rerender({ origin: forward, loading: false });
  await act(() => vi.advanceTimersByTimeAsync(500));
  await act(() => result.current.send());
  unmount();
  const undo = vi.mocked(sendWithUndo).mock.calls[0]![0];
  expect(await undo.savedDraft()).toEqual({ accountId: mailbox, messageId: "message" });
  expect(mailApi.saveDraft).toHaveBeenCalledWith(
    expect.objectContaining({ to: original.to, body: "Typed while waiting" + forward.quote() }),
  );
});

it("flushes a first keystroke on immediate close and leaves untouched drafts alone", async () => {
  const opened = composer();
  opened.unmount();
  expect(mailApi.saveDraft).not.toHaveBeenCalled();
  const { result, unmount } = composer();
  act(() => result.current.fields.setText("Quick edit"));
  unmount();
  expect(mailApi.saveDraft).toHaveBeenCalledWith(
    expect.objectContaining({ body: "Quick edit", expectRevision: "v1" }),
  );
});

it("does not arm delayed delivery when the final autosave discovers an earlier submit", async () => {
  const { result } = composer();
  vi.mocked(mailApi.saveDraft).mockResolvedValue({ gone: true, draftId: "draft" });
  act(() => result.current.fields.setText("Last edit"));
  await act(() => result.current.send());
  expect(sendWithUndo).not.toHaveBeenCalled();
  expect(result.current.draft.remote?.kind).toBe("gone");
  expect(onClose).not.toHaveBeenCalled();
});

it("keeps a user's typed Cc while To follows the eventual Reply-To", () => {
  const { result } = renderHook(() => useComposeFields());
  act(() => result.current.suggest({ to: "from@example.test" }, false));
  act(() => result.current.update({ cc: "copy@example.test", ccVisible: true }));
  act(() => result.current.suggest({ to: "reply@example.test", cc: "other@example.test" }, false));
  expect(result.current.recipients).toMatchObject({
    to: "reply@example.test",
    cc: "copy@example.test",
    ccVisible: true,
  });
});

it("retries a known remote revision without enabling Send on an offline read", async () => {
  const { result } = composer();
  vi.mocked(mailApi.getDraftVersion).mockResolvedValue({ messageId: remote.id, revision: "v2" });
  vi.spyOn(mailApi, "loadDraftVersion")
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({ ...remote, attachments: [] });
  await act(async () => focus());
  expect(result.current.canSend).toBe(false);
  expect(result.current.draft.remote?.kind).toBe("unavailable");
  await act(async () => result.current.draft.takeTheirs());
  expect(result.current.fields.recipients.to).toBe(remote.to);
  expect(result.current.canSend).toBe(true);
  expect(mailApi.saveDraft).not.toHaveBeenCalled();
});

it("does not mistake initialization or a server signature for an edit", async () => {
  const { result, unmount } = composer();
  act(() => {
    result.current.fields.setText("Normalized text", "seed");
    result.current.fields.setPickedAddress(sender.address, "seed");
  });
  await act(() => vi.advanceTimersByTimeAsync(2000));
  unmount();
  expect(mailApi.saveDraft).not.toHaveBeenCalled();
});

it("keeps the editor open while the final save fails, then retries once", async () => {
  const { result } = composer();
  vi.mocked(mailApi.saveDraft).mockRejectedValueOnce(new Error("offline"));
  act(() => result.current.fields.setText("Last edit"));
  await act(() => result.current.send());
  expect(result.current.draft.saveState).toBe("error");
  expect(onClose).not.toHaveBeenCalled();
  expect(sendWithUndo).not.toHaveBeenCalled();
  await act(async () => {
    await Promise.all([result.current.send(), result.current.send()]);
  });
  expect(sendWithUndo).toHaveBeenCalledTimes(1);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("requires a fresh Send when the user edits during the final save", async () => {
  const { result } = composer();
  let finish!: () => void;
  vi.mocked(mailApi.saveDraft).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ draftId: "draft", messageId: "message", revision: "v2" });
      }),
  );
  act(() => result.current.fields.setText("First edit"));
  let submitting!: Promise<void>;
  act(() => {
    submitting = result.current.send();
  });
  act(() => result.current.fields.setText("Changed again"));
  await act(async () => {
    finish();
    await submitting;
  });
  expect(sendWithUndo).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  await act(() => result.current.send());
  expect(mailApi.saveDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({ body: "Changed again", expectRevision: "v2" }),
  );
  expect(sendWithUndo).toHaveBeenCalledTimes(1);
});

it("keeps a forward without a note, including the quotation, when closed", async () => {
  const { result, rerender, unmount } = composer(forward, true);
  act(() => result.current.fields.update({ to: original.to }));
  rerender({ origin: forward, loading: false });
  await act(() => vi.advanceTimersByTimeAsync(600));
  unmount();
  expect(mailApi.saveDraft).toHaveBeenCalledWith(
    expect.objectContaining({ body: forward.quote(), to: original.to }),
  );
});
