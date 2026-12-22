// @vitest-environment jsdom
import { useMemo, useState, type PropsWithChildren, type ContextType } from "react";
import { Presentation } from "./workspace";
import { takeUndo } from "../../client/undo.ts";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import * as files from "../../client/compose-attachments.ts";
import { mailApi } from "../../client/api.ts";
import { queryKeys } from "../../client/query-keys.ts";
import { mailboxPrincipal } from "@otter/contracts/mail";
import { setHost } from "@otter/client/host";
import type { MessageDetail } from "../../client/types.ts";
import { useComposeFields } from "./use-compose-fields";
import { useComposeFiles } from "./use-compose-files";
import { useComposer } from "./use-composer";
import { sendWithUndo } from "./undo-send";
import { toast } from "@otter/ui/components/toast";
import { MAY_HAVE_BEEN_SENT } from "../../client/hooks.ts";

vi.mock("@otter/client/otter-account", () => ({
  followOtterAccount(update: (state: { user: null }) => void) {
    update({ user: null });
    return () => {};
  },
}));
vi.mock("./undo-send", () => ({ sendWithUndo: vi.fn() }));
vi.mock("./attachments", () => ({
  useComposeFileDrop: () => ({ isDragging: false, dropProps: {} }),
}));
vi.mock("@otter/ui/components/toast", () => ({
  toast: { info: vi.fn(), close: vi.fn(), error: vi.fn(), warning: vi.fn(), success: vi.fn() },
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
const attachment = {
  key: "file",
  name: "test.txt",
  mimeType: "text/plain",
  base64: "ZmlsZQ==",
  size: 4,
};
const onClose = vi.fn();
const notice = vi.fn(() => () => {});
const plain = (text: string) => ({ text, html: text });

type EditorProps = {
  origin: Parameters<typeof useComposer>[0]["origin"];
  loading: boolean;
  accountId?: string;
};

function composer(
  origin: EditorProps["origin"] = saved,
  loading = false,
  client = new QueryClient(),
  withAttachment = false,
  workspace = false,
) {
  function Wrapper({ children }: PropsWithChildren) {
    const [mode, show] =
      useState<NonNullable<ContextType<typeof Presentation>>["mode"]>("attached");
    const controls = useMemo(
      () =>
        workspace
          ? { mode, show, close: onClose, registerClose: () => () => {}, describe: () => {} }
          : null,
      [mode],
    );
    return (
      <QueryClientProvider client={client}>
        <Presentation.Provider value={controls}>{children}</Presentation.Provider>
      </QueryClientProvider>
    );
  }
  const initialProps: EditorProps = { origin, loading };
  return renderHook(
    ({ origin, loading, accountId = mailbox }: EditorProps) => {
      const fields = useComposeFields(origin.kind === "draft" ? original : {});
      const attachments = useComposeFiles(
        withAttachment ? { accountId, message: remote } : undefined,
      );
      const composer = useComposer({
        fields,
        sender,
        origin,
        accountId,
        onClose,
        attachments: loading ? { ...attachments, files: null, disabled: true } : attachments,
      });
      return { fields, ...composer };
    },
    {
      initialProps,
      wrapper: Wrapper,
    },
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

let focus: () => void;
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  setHost({
    storage: { get: () => null, set: () => {} },
    focused: () => true,
    onFocusChange(listener) {
      focus = listener;
      return () => {};
    },
    onLeave: () => () => {},
    notice,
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

const login = (username: string) => ({
  id: mailbox,
  email: sender.address,
  name: "Me",
  imap: {
    username,
    imap: { host: "in.example.test", port: 993, security: "tls" as const },
    smtp: { host: "out.example.test", port: 587, security: "starttls" as const },
  },
});

it("keeps an open editor with its original IMAP login through a stale Send callback and a reconnect", async () => {
  const client = new QueryClient();
  client.setQueryData(queryKeys.accounts(), [login("original")]);
  const { result } = composer(saved, false, client);
  act(() => result.current.fields.setBody(plain("Only for the original login")));
  const previous = result.current;
  expect(previous.canSend).toBe(true);
  await act(async () => {
    client.setQueryData(queryKeys.accounts(), [login("other")]);
    await previous.send();
    await vi.advanceTimersByTimeAsync(2000);
    focus();
  });
  expect(result.current.draft.identity.mailboxChanged).toBe(true);
  expect(result.current.canSend).toBe(false);
  expect(mailApi.saveDraft).not.toHaveBeenCalled();
  expect(mailApi.getDraftVersion).not.toHaveBeenCalled();
  expect(sendWithUndo).not.toHaveBeenCalled();
  await act(async () => {
    client.setQueryData(queryKeys.accounts(), [login("original")]);
    await vi.advanceTimersByTimeAsync(2000);
  });
  await act(() => result.current.send());
  expect(mailApi.saveDraft).toHaveBeenCalledWith(
    expect.objectContaining({
      principal: mailboxPrincipal(login("original")),
      body: "Only for the original login",
    }),
  );
  const pending = vi.mocked(sendWithUndo).mock.calls[0]![0];
  await pending.send();
  expect(vi.mocked(mailApi.sendMessage).mock.calls[0]?.[0].principal).toBe(
    mailboxPrincipal(login("original")),
  );
});

it("prevents a stale Discard callback from pruning or deleting a replacement mailbox's draft", async () => {
  const client = new QueryClient();
  client.setQueryData(queryKeys.accounts(), [login("original")]);
  const { result } = composer(saved, false, client);
  const remove = vi.spyOn(mailApi, "deleteDraft").mockResolvedValue({ ok: true });
  const discard = result.current.discard;
  await act(async () => {
    client.setQueryData(queryKeys.accounts(), [login("other")]);
    discard();
  });
  expect(remove).not.toHaveBeenCalled();
  expect(saved.prune).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

it("does not arm delivery after the IMAP login changes during the final save", async () => {
  const client = new QueryClient();
  client.setQueryData(queryKeys.accounts(), [login("original")]);
  const { result } = composer(saved, false, client);
  vi.mocked(mailApi.saveDraft).mockImplementationOnce(async () => {
    client.setQueryData(queryKeys.accounts(), [login("other")]);
    return { draftId: "draft", messageId: "message", revision: "v2" };
  });
  act(() => result.current.fields.setBody(plain("Private text")));
  await act(() => result.current.send());
  expect(sendWithUndo).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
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
    result.current.fields.setBody(plain("Typed while waiting"));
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
  act(() => result.current.fields.setBody(plain("Quick edit")));
  unmount();
  expect(mailApi.saveDraft).toHaveBeenCalledWith(
    expect.objectContaining({ body: "Quick edit", expectRevision: "v1" }),
  );
});

it("keeps the edited HTML when the editor detaches before the final draft save", () => {
  const { result, unmount } = composer();
  act(() =>
    result.current.fields.setBody({ text: "Quick edit", html: "<strong>Quick edit</strong>" }),
  );
  unmount();
  expect(mailApi.saveDraft).toHaveBeenCalledWith(
    expect.objectContaining({
      body: "Quick edit",
      bodyHtml: '<div dir="auto"><strong>Quick edit</strong></div>',
    }),
  );
});

it("does not arm delayed delivery when the final autosave discovers an earlier submit", async () => {
  const { result } = composer();
  vi.mocked(mailApi.saveDraft).mockResolvedValue({ gone: true, draftId: "draft" });
  act(() => result.current.fields.setBody(plain("Last edit")));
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
    result.current.fields.setBody(plain("Normalized text"), "seed");
    result.current.fields.setPickedAddress(sender.address, "seed");
  });
  await act(() => vi.advanceTimersByTimeAsync(2000));
  unmount();
  expect(mailApi.saveDraft).not.toHaveBeenCalled();
});

it("keeps the editor open while the final save fails, then retries once", async () => {
  const { result } = composer();
  vi.mocked(mailApi.saveDraft).mockRejectedValueOnce(new Error("offline"));
  act(() => result.current.fields.setBody(plain("Last edit")));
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
  act(() => result.current.fields.setBody(plain("First edit")));
  let submitting!: Promise<void>;
  act(() => {
    submitting = result.current.send();
  });
  act(() => result.current.fields.setBody(plain("Changed again")));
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

it("finishes a draft with all the original attachments when closing during download", async () => {
  let finish!: () => void;
  vi.spyOn(files, "loadMessageAttachments").mockImplementationOnce(
    (_account, _message, _attachments, signal) =>
      new Promise((resolve) => {
        finish = () => {
          if (!signal?.aborted) resolve([attachment]);
        };
      }),
  );
  const { result, unmount } = composer(forward, false, new QueryClient(), true);
  act(() => {
    result.current.fields.update({ to: original.to });
    result.current.fields.setBody(plain("Keep this"));
  });
  expect(result.current.canSend).toBe(false);
  unmount();
  expect(mailApi.saveDraft).not.toHaveBeenCalled();
  await act(async () => finish());
  expect(mailApi.saveDraft).toHaveBeenCalledWith(
    expect.objectContaining({ body: "Keep this" + forward.quote(), attachments: [attachment] }),
  );
});

it("keeps a saved draft in the first mailbox when saving in the next mailbox fails", async () => {
  const origin = { kind: "new" } as const;
  const { result, rerender } = composer(origin);
  const remove = vi.spyOn(mailApi, "deleteDraft").mockResolvedValue({ ok: true });
  act(() => result.current.fields.setBody(plain("Keep a copy")));
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(mailApi.saveDraft).toHaveBeenCalledOnce();
  vi.mocked(mailApi.saveDraft).mockRejectedValueOnce(new Error("offline"));
  rerender({ origin, loading: false, accountId: "second" });
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(result.current.draft.saveState).toBe("error");
  expect(remove).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(5500));
  expect(result.current.draft.saveState).toBe("saved");
  expect(remove).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      accountId: mailbox,
      draftId: "draft",
      owner: null,
      expectRevision: "v3",
    }),
  );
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

it("leaves Escape to the From menu and the IME before closing the editor", () => {
  composer();
  const menu = document.createElement("div");
  menu.role = "menu";
  document.body.append(menu);
  const escape = (isComposing = false) =>
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", isComposing, cancelable: true }),
    );
  expect(escape()).toBe(true);
  menu.remove();
  expect(escape(true)).toBe(true);
  expect(onClose).not.toHaveBeenCalled();
  expect(escape()).toBe(false);
  expect(onClose).toHaveBeenCalledOnce();
});

it("keeps local edits in a separate draft when closed during a remote reload", async () => {
  const { result, unmount } = composer();
  const loading = deferred<MessageDetail>();
  vi.spyOn(mailApi, "loadDraftVersion").mockReturnValue(loading.promise);
  await act(async () => focus());
  expect(mailApi.loadDraftVersion).toHaveBeenCalledOnce();
  act(() => result.current.fields.setBody(plain("While loading")));
  unmount();
  await act(async () => loading.resolve(remote));
  expect(mailApi.saveDraft).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      draftId: undefined,
      expectRevision: undefined,
      body: "While loading",
    }),
  );
});

it.each([
  { draftId: "draft", gone: true as const },
  { draftId: "draft", conflict: true as const, messageId: "elsewhere" },
])("preserves edits when the last save reports $draftId changed after close", async (response) => {
  const { result, unmount } = composer();
  vi.mocked(mailApi.saveDraft).mockResolvedValueOnce(response);
  const load = vi.spyOn(mailApi, "loadDraftVersion").mockResolvedValue(remote);
  act(() => result.current.fields.setBody(plain("Last edit")));
  unmount();
  await act(async () => {});
  const saves = vi.mocked(mailApi.saveDraft).mock.calls.map(([p]) => p);
  expect(saves).toHaveLength(2);
  expect(saves[0]).toMatchObject({ draftId: "draft", expectRevision: "v1" });
  expect(saves[1]).toMatchObject({
    draftId: undefined,
    expectRevision: undefined,
    body: "Last edit",
  });
  expect(saves[0]!.sessionKey).not.toEqual(saves[1]!.sessionKey);
  expect(load).not.toHaveBeenCalled();
  expect(sendWithUndo).not.toHaveBeenCalled();
});

it("never loads another sender's draft when a previous save discovers a conflict", async () => {
  const origin = { kind: "new" } as const;
  const { result, rerender } = composer(origin);
  const later = deferred<Awaited<ReturnType<typeof mailApi.saveDraft>>>();
  const load = vi.spyOn(mailApi, "loadDraftVersion").mockResolvedValue(remote);
  vi.spyOn(mailApi, "deleteDraft").mockResolvedValue({ ok: true });
  act(() => result.current.fields.setBody(plain("First")));
  await act(() => vi.advanceTimersByTimeAsync(2000));
  vi.mocked(mailApi.saveDraft).mockReturnValueOnce(later.promise);
  act(() => result.current.fields.setBody(plain("Second")));
  await act(() => vi.advanceTimersByTimeAsync(2000));
  rerender({ origin, loading: false, accountId: "second" });
  await act(async () => later.resolve({ draftId: "draft", conflict: true, messageId: "other" }));
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(load).not.toHaveBeenCalled();
  expect(mailApi.saveDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({ accountId: "second", draftId: undefined, body: "Second" }),
  );
});

it("cancels the failed save's retry after a newer edit saves successfully", async () => {
  const { result } = composer();
  vi.mocked(mailApi.saveDraft).mockRejectedValueOnce(new Error("offline"));
  act(() => result.current.fields.setBody(plain("First")));
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(result.current.draft.saveState).toBe("error");
  act(() => result.current.fields.setBody(plain("Second")));
  await act(() => vi.advanceTimersByTimeAsync(4000));
  expect(result.current.draft.saveState).toBe("saved");
  act(() => result.current.fields.setBody(plain("Sti")));
  await act(() => vi.advanceTimersByTimeAsync(600));
  expect(mailApi.saveDraft).toHaveBeenCalledTimes(2);
  act(() => result.current.fields.setBody(plain("Still typing")));
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(mailApi.saveDraft).toHaveBeenCalledTimes(3);
  expect(mailApi.saveDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({ body: "Still typing" }),
  );
});

it.each([true, false])(
  "only reports losing edits if the queued close fails (saved: %s)",
  async (savedOnClose) => {
    const { result, unmount } = composer();
    const first = deferred<void>();
    vi.mocked(mailApi.saveDraft).mockImplementationOnce(async () => {
      await first.promise;
      throw new Error("offline");
    });
    act(() => result.current.fields.setBody(plain("First edit")));
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(mailApi.saveDraft).toHaveBeenCalledOnce();
    act(() => result.current.fields.setBody(plain("Final edit")));
    if (!savedOnClose) vi.mocked(mailApi.saveDraft).mockRejectedValueOnce(new Error("offline"));
    unmount();
    await act(async () => first.resolve());
    expect(mailApi.saveDraft).toHaveBeenCalledTimes(2);
    expect(mailApi.saveDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({ body: "Final edit" }),
    );
    expect(notice).toHaveBeenCalledTimes(savedOnClose ? 0 : 1);
  },
);

it("keeps a changed draft on close if lookup has not identified the provider copy", async () => {
  const { result, unmount } = composer({ ...saved, ready: false, draftId: null });
  act(() => result.current.fields.setBody(plain("Unconfirmed but important")));
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(mailApi.saveDraft).not.toHaveBeenCalled();
  await act(async () => unmount());
  expect(mailApi.saveDraft).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      draftId: undefined,
      expectRevision: undefined,
      body: "Unconfirmed but important",
    }),
  );
  expect(sendWithUndo).not.toHaveBeenCalled();
});

it("evicts the old body when a final save updates a draft in place", async () => {
  const client = new QueryClient();
  const key = queryKeys.message(mailbox, "message");
  client.setQueryData(key, remote);
  const { result, unmount } = composer(saved, false, client);
  act(() => result.current.fields.setBody(plain("Updated")));
  unmount();
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(mailApi.saveDraft).toHaveBeenCalled();
  expect(client.getQueryData(key)).toBeUndefined();
});

it("does not discard a version another editor wrote after ours", async () => {
  const remove = vi.spyOn(mailApi, "deleteDraft").mockResolvedValue({ ok: false });
  const { result } = composer();
  await act(async () => result.current.discard());
  expect(notice).toHaveBeenCalledWith(
    expect.objectContaining({ tone: "error", title: expect.stringMatching(/changed elsewhere/) }),
  );
  expect(remove).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      accountId: mailbox,
      draftId: "draft",
      expectRevision: "v1",
    }),
  );
});

it("keeps the downloaded files if the final save needs a separate draft after close", async () => {
  const download = deferred<(typeof attachment)[]>();
  const load = vi.spyOn(files, "loadMessageAttachments").mockReturnValueOnce(download.promise);
  vi.mocked(mailApi.saveDraft).mockResolvedValueOnce({
    draftId: "draft",
    conflict: true,
    messageId: "elsewhere",
  });
  const { result, unmount } = composer(saved, false, new QueryClient(), true);
  act(() => result.current.fields.setBody(plain("Keep these words")));
  unmount();
  await act(async () => download.resolve([attachment]));
  const saves = vi.mocked(mailApi.saveDraft).mock.calls.map(([p]) => p);
  expect(saves).toHaveLength(2);
  expect(saves[0]).toMatchObject({ draftId: "draft", attachments: [attachment] });
  expect(saves[1]).toMatchObject({
    draftId: undefined,
    body: "Keep these words",
    attachments: [attachment],
  });
  expect(load).toHaveBeenCalledOnce();
});

it("does not overwrite a saved draft with missing files if the download fails during close", async () => {
  let fail!: () => void;
  vi.spyOn(files, "loadMessageAttachments").mockImplementationOnce(
    () =>
      new Promise((_res, reject) => {
        fail = () => reject(new Error("download failed"));
      }),
  );
  const { result, unmount } = composer(saved, false, new QueryClient(), true);
  act(() => result.current.fields.setBody(plain("Keep these words")));
  unmount();
  await act(async () => fail());
  expect(mailApi.saveDraft).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      draftId: undefined,
      expectRevision: undefined,
      body: "Keep these words",
    }),
  );
  expect(sendWithUndo).not.toHaveBeenCalled();
});

it("allows only one remote version read at a time", async () => {
  const version = deferred<{ messageId: string }>();
  vi.mocked(mailApi.getDraftVersion).mockReturnValueOnce(version.promise);
  const { unmount } = composer();
  await act(async () => {
    focus();
    focus();
  });
  expect(mailApi.getDraftVersion).toHaveBeenCalledOnce();
  unmount();
  await act(async () => version.resolve({ messageId: "same" }));
});

it("keeps the previous revision guard when the provider acknowledges only the draft id", async () => {
  const { result } = composer();
  vi.mocked(mailApi.saveDraft).mockResolvedValueOnce({ draftId: "draft" });
  act(() => result.current.fields.setBody(plain("Update")));
  await act(() => vi.advanceTimersByTimeAsync(2000));
  act(() => result.current.fields.setBody(plain("And another")));
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(mailApi.saveDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({
      draftId: "draft",
      expectRevision: "v1",
      expectMessageId: "message",
    }),
  );
});

it("leaves unconfirmed reply recipients empty when closing before Reply-To loads", async () => {
  const { result, unmount } = composer({
    kind: "reply",
    subject: "Re: Example",
    threadId: "thread",
    replyTo: "last",
    ready: false,
  });
  act(() => {
    result.current.fields.suggest(
      { to: "unverified@example.test", cc: "unverified-cc@example.test" },
      false,
    );
    result.current.fields.setBody(plain("Wait for the right recipient"));
  });
  expect(result.current.canSend).toBe(false);
  await act(async () => unmount());
  expect(mailApi.saveDraft).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      to: "",
      cc: undefined,
      body: "Wait for the right recipient",
    }),
  );
});

it("keeps the original recipients out of the copy after a stale read and a sender change", async () => {
  const origin = { kind: "new" } as const;
  const { result, rerender } = composer(origin);
  const loading = deferred<MessageDetail>();
  vi.spyOn(mailApi, "loadDraftVersion").mockReturnValueOnce(loading.promise);
  vi.spyOn(mailApi, "deleteDraft").mockResolvedValue({ ok: false });
  act(() => result.current.fields.setBody(plain("For me")));
  await act(() => vi.advanceTimersByTimeAsync(2000));
  vi.mocked(mailApi.getDraftVersion).mockResolvedValue({ messageId: "another", revision: "v8" });
  await act(async () => focus());
  expect(mailApi.loadDraftVersion).toHaveBeenCalledOnce();
  rerender({ origin, loading: false, accountId: "second" });
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(mailApi.saveDraft).toHaveBeenCalledTimes(2);
  await act(async () => loading.resolve(remote));
  expect(result.current.draft.remote).toBeNull();
  expect(result.current.fields.recipients.to).toBe("");
  expect(mailApi.saveDraft).toHaveBeenLastCalledWith(
    expect.objectContaining({ accountId: "second", draftId: undefined }),
  );
});

it("does not save or send a suggested reply with only a signature", async () => {
  const { result, unmount } = composer({
    kind: "reply",
    subject: "Re: Test",
    threadId: "thread",
    replyTo: "last",
    ready: true,
  });
  act(() => {
    result.current.fields.suggest({ to: "a@example.test" }, false);
    result.current.fields.setBody({ ...plain("Default"), signature: "Default", authored: false });
  });
  expect(result.current.canSend).toBe(false);
  await act(() => vi.advanceTimersByTimeAsync(2000));
  act(() => result.current.close());
  expect(onClose).toHaveBeenCalledOnce();
  unmount();
  expect(mailApi.saveDraft).not.toHaveBeenCalled();
});

it("closes real work only after saving, and clears a new draft emptied after autosave", async () => {
  const remove = vi.spyOn(mailApi, "deleteDraft").mockResolvedValue({ ok: true });
  const { result } = composer({ kind: "new" });
  act(() => result.current.fields.setBody(plain("My note")));
  await act(() => vi.advanceTimersByTimeAsync(2000));
  act(() => result.current.fields.setBody({ ...plain("Signature"), authored: false }));
  await act(async () => result.current.close());
  expect(remove).toHaveBeenCalledWith(
    expect.objectContaining({ draftId: "draft", expectRevision: "v3" }),
  );
  expect(onClose).toHaveBeenCalledOnce();
});

it("keeps unsynced text open if neither provider nor local storage can save", async () => {
  vi.mocked(mailApi.saveDraft).mockRejectedValue(new Error("offline"));
  const { result } = composer({ kind: "new" });
  act(() => result.current.fields.setBody(plain("Not synced")));
  await act(async () => result.current.close());
  expect(result.current.draft.isLocal()).toBe(false);
  expect(onClose).not.toHaveBeenCalled();
  vi.mocked(mailApi.saveDraft).mockResolvedValue({ draftId: "draft", messageId: "message" });
  await act(async () => result.current.close());
  expect(onClose).toHaveBeenCalledOnce();
});

it("undoes discard in place and deletes only when the second undo window expires", async () => {
  const remove = vi.spyOn(mailApi, "deleteDraft").mockResolvedValue({ ok: true });
  const { result } = composer(saved, false, new QueryClient(), false, true);
  act(() => result.current.discard());
  await act(() => vi.advanceTimersByTimeAsync(9000));
  const undo = takeUndo();
  expect(undo?.kind).toBe("callback");
  if (undo?.kind === "callback") act(() => undo.run());
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(remove).not.toHaveBeenCalled();
  expect(result.current.fields.text).toBe("Original");
  act(() => result.current.discard());
  await act(() => vi.advanceTimersByTimeAsync(10001));
  expect(remove).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();
  expect(takeUndo()).toBeNull();
});
it("refreshes the thread after minimizing a new reply without closing it", async () => {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const { result } = composer(
    { kind: "reply", subject: "Re: One", threadId: "thread", replyTo: "id", ready: true },
    false,
    client,
    false,
    true,
  );
  act(() => result.current.fields.setBody(plain("Reply to keep")));
  await act(async () => result.current.present("minimized"));
  expect(mailApi.saveDraft).toHaveBeenCalledOnce();
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ["gmail:thread"] });
  expect(onClose).not.toHaveBeenCalled();
});

it("closes after scheduling a send, and keeps the draft open when scheduling fails", async () => {
  const { result } = composer(saved);
  act(() => result.current.fields.setBody(plain("Later")));
  vi.mocked(mailApi.sendMessage).mockRejectedValueOnce(new Error("Offline"));
  await act(async () => {
    await expect(result.current.send(5_000)).rejects.toThrow("Offline");
  });
  expect(onClose).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
  expect(result.current.canSend).toBe(true);

  await act(() => result.current.send(5_000));
  expect(vi.mocked(mailApi.sendMessage).mock.lastCall?.[0]).toMatchObject({
    scheduledAt: 5_000,
    body: "Later",
  });
  expect(toast.success).toHaveBeenCalledWith("Send scheduled", expect.anything());
  expect(sendWithUndo).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledOnce();
});

it("warns that a scheduled send may already have been sent", async () => {
  const { result } = composer(saved);
  act(() => result.current.fields.setBody(plain("Later")));
  vi.mocked(mailApi.sendMessage).mockResolvedValueOnce({ status: "uncertain" });
  await act(() => result.current.send(5_000));
  expect(toast.warning).toHaveBeenCalledWith(MAY_HAVE_BEEN_SENT, { timeout: 0 });
  expect(toast.success).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledOnce();
});
