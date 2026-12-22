import { unlessAborted } from "@otter/runtime/pool";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { answering } from "@otter/runtime/testing";
import { forgetFolders, mailboxOf, readMailbox, type Mailbox } from "./folders.ts";

const kv = new Map<string, string>();
const graph = vi.hoisted(() => vi.fn());
const graphAll = vi.hoisted(() => vi.fn());
const graphBatch = vi.hoisted(() => vi.fn());

vi.mock("../../storage/database.ts", () => ({ atomic: <A>(work: A) => work }));
vi.mock("../../storage/mail-store.ts", () => ({
  getKv: (k: string) => Effect.sync(() => kv.get(k) ?? null),
  setKv: (k: string, v: string) => Effect.sync(() => void kv.set(k, v)),
  countUnreadForLabel: () => Effect.sync(() => 0),
  countMessagesForLabel: () => Effect.sync(() => 0),
}));

vi.mock("@otter/runtime/connections/graph", async (original) => ({
  ...(await original()),
  askGraph: (_answer: unknown, ...request: unknown[]) => answering(graph)(...request),
  askGraphAll: (_item: unknown, ...request: unknown[]) => answering(graphAll)(...request),
  graphBatch: answering(graphBatch),
}));

const ME = "me@contoso.test";

const existingMailbox: Mailbox = {
  wellKnown: {
    inbox: "inbox-id",
    archive: "archive-id",
    recoverableitemsdeletions: "rec-del",
    recoverableitemspurges: "rec-purge",
    recoverableitemsversions: "rec-ver",
  },
  folders: [
    {
      id: "inbox-id",
      name: "Inbox",
      parentId: null,
      unread: 1,
      total: 5,
      labelId: "INBOX",
    },
  ],
  categories: [{ name: "Important", color: "preset0" }],
};

beforeEach(() => {
  kv.clear();
  forgetFolders(ME);
  graph.mockReset();
  graphAll.mockReset();
  graphBatch.mockReset();
  kv.set(`outlookMailbox:${ME}`, JSON.stringify(existingMailbox));
  graphAll.mockResolvedValue([
    { id: "inbox-id", displayName: "Inbox", unreadItemCount: 1, totalItemCount: 5 },
  ]);
});

afterEach(() => {
  forgetFolders(ME);
});

describe("Outlook readMailbox cancellation", () => {
  it("re-throws abort errors from masterCategories and preserves cached categories", async () => {
    const deadline = new AbortController();
    graph.mockImplementation(async (_account: string, path: string) => {
      if (path === "/me/outlook/masterCategories") {
        const reason = new DOMException("The request timed out.", "TimeoutError");
        deadline.abort(reason);
        throw reason;
      }
      return {};
    });

    await expect(
      Effect.runPromise(unlessAborted(readMailbox(ME, { mark: () => {} }), deadline.signal)),
    ).rejects.toThrow("timed out");

    expect(mailboxOf(ME)?.categories).toEqual([{ name: "Important", color: "preset0" }]);
    expect(JSON.parse(kv.get(`outlookMailbox:${ME}`)!).categories).toEqual([
      { name: "Important", color: "preset0" },
    ]);
  });

  it("still falls back to empty categories on a non-abort masterCategories failure", async () => {
    graph.mockImplementation(async (_account: string, path: string) => {
      if (path === "/me/outlook/masterCategories") throw new Error("masterCategories unavailable");
      return {};
    });

    const result = await Effect.runPromise(
      readMailbox(ME, {
        mark: () => {},
      }),
    );
    expect(result.categories).toEqual([]);
  });

  it("does not suppress Recoverable Items retries for an hour when the batch is aborted", async () => {
    const withoutRecoverable: Mailbox = {
      ...existingMailbox,
      wellKnown: { inbox: "inbox-id", archive: "archive-id" },
    };
    kv.set(`outlookMailbox:${ME}`, JSON.stringify(withoutRecoverable));
    forgetFolders(ME);

    const deadline = new AbortController();
    graphBatch.mockImplementationOnce(async () => {
      const reason = new DOMException("The request timed out.", "TimeoutError");
      deadline.abort(reason);
      throw reason;
    });
    await expect(
      Effect.runPromise(unlessAborted(readMailbox(ME, { mark: () => {} }), deadline.signal)),
    ).rejects.toThrow("timed out");
    expect(graphBatch).toHaveBeenCalledTimes(1);

    // Immediately retrying must still query Recoverable Items rather than waiting an hour.
    graphBatch.mockResolvedValueOnce([
      { status: 200, body: { id: "rec-del" } },
      { status: 200, body: { id: "rec-purge" } },
      { status: 200, body: { id: "rec-ver" } },
    ]);
    graph.mockResolvedValue({ value: [] });
    const result = await Effect.runPromise(readMailbox(ME));
    expect(graphBatch).toHaveBeenCalledTimes(2);
    expect(result.wellKnown.recoverableitemsdeletions).toBe("rec-del");
  });

  it("does not suppress Recoverable Items retries when readMailbox aborts after graphBatch before committing", async () => {
    const withoutRecoverable: Mailbox = {
      ...existingMailbox,
      wellKnown: { inbox: "inbox-id", archive: "archive-id" },
    };
    kv.set(`outlookMailbox:${ME}`, JSON.stringify(withoutRecoverable));
    forgetFolders(ME);

    // graphBatch succeeds, then folder listing aborts before the mailbox snapshot commits.
    const deadline = new AbortController();
    graphBatch.mockResolvedValueOnce([
      { status: 200, body: { id: "rec-del" } },
      { status: 404, body: {} },
      { status: 404, body: {} },
    ]);
    graphAll.mockImplementationOnce(async () => {
      const reason = new DOMException("The request timed out.", "TimeoutError");
      deadline.abort(reason);
      throw reason;
    });

    await expect(
      Effect.runPromise(unlessAborted(readMailbox(ME, { mark: () => {} }), deadline.signal)),
    ).rejects.toThrow("timed out");
    expect(graphBatch).toHaveBeenCalledTimes(1);
    expect(mailboxOf(ME)?.wellKnown.recoverableitemsdeletions).toBeUndefined();

    // Because the snapshot never committed, an immediate retry must still query Recoverable Items.
    graphBatch.mockResolvedValueOnce([
      { status: 200, body: { id: "rec-del" } },
      { status: 404, body: {} },
      { status: 404, body: {} },
    ]);
    graph.mockResolvedValue({ value: [] });
    const committed = await Effect.runPromise(readMailbox(ME));
    expect(graphBatch).toHaveBeenCalledTimes(2);
    expect(committed.wellKnown.recoverableitemsdeletions).toBe("rec-del");

    // Once committed, missing recoverable folders are not re-queried immediately.
    await Effect.runPromise(readMailbox(ME));
    expect(graphBatch).toHaveBeenCalledTimes(2);
  });
});
