// @vitest-environment jsdom
import { createElement, type PropsWithChildren } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { setHost } from "@otter/client/host";

import { mailApi, type SaveDraftParams, type SaveDraftResult } from "./api.ts";
import { queryKeys } from "./query-keys.ts";
import { useDraftAutosave } from "./use-draft-autosave.ts";

vi.mock("@otter/client/otter-account", () => ({
  followOtterAccount(update: (state: { user: null }) => void) {
    update({ user: null });
    return () => {};
  },
}));

const notice = vi.fn(() => () => {});
const first = "ann@example.test";
const second = "work@example.test";
const login = (id: string, username = id) => ({
  id,
  email: id,
  name: "Ann",
  imap: {
    username,
    imap: { host: "in.example.test", port: 993, security: "tls" as const },
    smtp: { host: "out.example.test", port: 587, security: "starttls" as const },
  },
});

type Options = Partial<Parameters<typeof useDraftAutosave>[0]> & { text: string };

const contentOf = (text: string) => ({
  to: "bob@example.test",
  subject: "Dinner",
  body: text,
  attachments: [],
});

function editor(options: Options) {
  const client = new QueryClient();
  client.setQueryData(queryKeys.accounts(), [login(first), login(second)]);
  const Wrapper = ({ children }: PropsWithChildren) =>
    createElement(QueryClientProvider, { client }, children);
  const hook = renderHook(
    ({ text, ...rest }: Options) =>
      useDraftAutosave({
        accountId: first,
        signal: text,
        getPayload: () => contentOf(text),
        onRemoteChange: async () => () => undefined,
        ...rest,
      }),
    { initialProps: options, wrapper: Wrapper },
  );
  return { client, ...hook };
}

const save = vi.fn<(params: SaveDraftParams) => Promise<SaveDraftResult>>();
const request = (index: number) => save.mock.calls[index]![0];
const autosave = () => act(() => vi.advanceTimersByTimeAsync(1500));

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  setHost({
    storage: { get: () => null, set: () => {} },
    focused: () => false,
    onFocusChange: () => () => {},
    onLeave: () => () => {},
    notice,
    agentMark: () => undefined,
  });
  save.mockReset();
  vi.spyOn(mailApi, "saveDraft").mockImplementation(save);
  vi.spyOn(mailApi, "deleteDraft").mockResolvedValue({ ok: true });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  notice.mockClear();
});

it("pins the thread Gmail assigned on the first save and guards the next with its version", async () => {
  save.mockResolvedValueOnce({ draftId: "d1", messageId: "m1", threadId: "t1", revision: "r1" });
  save.mockResolvedValueOnce({ draftId: "d1", messageId: "m2", revision: "r2" });
  save.mockResolvedValueOnce({ draftId: "d1" });
  save.mockResolvedValueOnce({ draftId: "d1", messageId: "m4" });
  const { rerender, result } = editor({ text: "" });

  rerender({ text: "a" });
  await autosave();
  expect(request(0)).toMatchObject({ accountId: first, body: "a" });
  expect(request(0).draftId).toBeUndefined();
  expect(request(0).expectMessageId).toBeUndefined();
  expect(request(0).expectRevision).toBeUndefined();
  expect(request(0).threadId).toBeUndefined();
  expect(result.current.saveState).toBe("saved");

  rerender({ text: "ab" });
  await autosave();
  expect(request(1)).toMatchObject({
    draftId: "d1",
    expectMessageId: "m1",
    expectRevision: "r1",
    threadId: "t1",
    sessionKey: request(0).sessionKey,
  });

  rerender({ text: "abc" });
  await autosave();
  expect(request(2)).toMatchObject({ expectMessageId: "m2", expectRevision: "r2" });

  rerender({ text: "abcd" });
  await autosave();
  expect(request(3)).toMatchObject({ expectMessageId: "m2", expectRevision: "r2" });
  expect(mailApi.deleteDraft).not.toHaveBeenCalled();
});

it("copies a draft to the next mailbox before removing only the version it copied", async () => {
  const order: string[] = [];
  save.mockResolvedValueOnce({ draftId: "d1", messageId: "m1", threadId: "t1", revision: "r1" });
  save.mockImplementationOnce(async () => {
    order.push("saved");
    return { draftId: "d2", messageId: "m9" };
  });
  vi.mocked(mailApi.deleteDraft).mockImplementation(async () => {
    order.push("deleted");
    return { ok: true };
  });
  const { rerender } = editor({ text: "" });
  rerender({ text: "a" });
  await autosave();
  rerender({ text: "ab", accountId: second });
  await autosave();

  expect(request(1)).toMatchObject({ accountId: second, sessionKey: request(0).sessionKey });
  for (const guard of ["draftId", "expectMessageId", "expectRevision", "threadId"] as const)
    expect(request(1)[guard]).toBeUndefined();
  expect(order).toEqual(["saved", "deleted"]);
  expect(mailApi.deleteDraft).toHaveBeenCalledWith(
    expect.objectContaining({
      accountId: first,
      draftId: "d1",
      expectRevision: "r1",
      sessionKey: request(0).sessionKey,
    }),
  );
});

it("drops the answer to a save whose mailbox reconnected with another login", async () => {
  let answer!: (result: SaveDraftResult) => void;
  save.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
  const clear = vi.fn();
  const { client, rerender, result } = editor({ text: "", recovery: { write: vi.fn(), clear } });
  rerender({ text: "a", recovery: { write: vi.fn(), clear } });
  await autosave();
  expect(result.current.saveState).toBe("saving");
  await act(async () => {
    client.setQueryData(queryKeys.accounts(), [login(first, "someone-else"), login(second)]);
    answer({ draftId: "d1", messageId: "m1" });
  });
  expect(result.current.saveState).toBe("idle");
  expect(clear).not.toHaveBeenCalled();
});

it("keeps an unsaved request on this device and retries it", async () => {
  save.mockRejectedValueOnce(new Error("offline"));
  save.mockResolvedValueOnce({ draftId: "d1", messageId: "m1" });
  const recovery = { write: vi.fn().mockResolvedValue(true), clear: vi.fn() };
  const { rerender, result } = editor({ text: "", recovery });
  rerender({ text: "a", recovery });
  await autosave();
  expect(recovery.write).toHaveBeenCalledWith(request(0));
  expect(result.current.saveState).toBe("error");
  expect(recovery.clear).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(save).toHaveBeenCalledTimes(2);
  expect(result.current.saveState).toBe("saved");
  expect(recovery.clear).toHaveBeenCalledTimes(1);
});

it("reports the last edits lost only when neither the provider nor this device kept them", async () => {
  for (const kept of [true, false]) {
    save.mockRejectedValueOnce(new Error("offline"));
    const recovery = { write: vi.fn().mockResolvedValue(kept), clear: vi.fn() };
    const { rerender, unmount } = editor({ text: "", recovery });
    rerender({ text: "a", recovery });
    unmount();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(recovery.write).toHaveBeenCalledTimes(1);
    expect(notice).toHaveBeenCalledTimes(kept ? 0 : 1);
  }
  expect(save).toHaveBeenCalledTimes(2);
});

it("saves the last edits as a new draft when the draft is gone by the time the editor closes", async () => {
  save.mockResolvedValueOnce({ gone: true, draftId: "d1" });
  save.mockResolvedValueOnce({ draftId: "d2", messageId: "m2" });
  const initial = { initialDraftId: "d1", initialMessageId: "m1", initialRevision: "r1" };
  const { rerender, unmount } = editor({ text: "", ...initial });
  rerender({ text: "a", ...initial });
  unmount();
  expect(save, "sent before yielding, so closing the window can't lose it").toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(save).toHaveBeenCalledTimes(2);
  expect(request(1)).toMatchObject({ body: "a", accountId: first });
  expect(request(1).draftId).toBeUndefined();
  expect(request(1).expectRevision).toBeUndefined();
  expect(request(1).sessionKey).not.toBe(request(0).sessionKey);
});
