import { mailProvider } from "./mail-provider.ts";
import { DatabaseSync } from "node:sqlite";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { gate } from "@otter/runtime/testing";
import { attempt } from "@otter/runtime/effects";
import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/test-host";
import { settleLabelWrite } from "@otter/extension-mail/core/operations/label-writes";
import { closeMailbox, closeMailboxes, mailboxSession } from "@otter/runtime/connections/session";
import { labels } from "@otter/extension-mail/core/operations/labels";
import { changes } from "@otter/extension-mail/core/operations/changes";
import {
  getLabels,
  putLabel,
  getMessageLabelIds,
  upsertMessages,
  applyLabelChanges,
  removeAccountData,
} from "@otter/extension-mail/core/storage/mail-store";
import {
  forgetPendingLabels,
  hasPendingLabelWrites,
} from "@otter/extension-mail/core/storage/pending-label-writes";

const provider = vi.hoisted(() => ({
  trashMessage: vi.fn(),
  getSummaries: vi.fn(),
  updateLabel: vi.fn(),
  listLabels: vi.fn(),
}));
vi.mock("@otter/extension-mail/core/providers/index", () => ({
  capabilitiesOf: () => ({}),
  providerFor: () => mailProvider(provider),
}));
vi.mock("@otter/extension-mail/core/sync/notifier", () => ({
  updateDockBadge: vi.fn().mockReturnValue(Effect.void),
}));
vi.mock("@otter/runtime/connections/account-store", () => ({
  grantsService: () => true,
  providerKindOf: () => "gmail",
}));
vi.mock("@otter/runtime/logger", () => ({ logger: { failure: vi.fn() } }));

let db: DatabaseSync;
beforeEach(async () => {
  db = new DatabaseSync(":memory:");
  setTestHost({ database: () => db } as unknown as Platform);
  await Effect.runPromise(
    upsertMessages(
      "me",
      ["a", "b"].map((id) => ({
        id,
        threadId: "same",
        fromName: "",
        fromEmail: "them@example.com",
        to: "me@example.com",
        subject: id,
        date: 1,
        snippet: "",
        labelIds: ["UNREAD", "INBOX"],
        unread: true,
        starred: false,
        hasAttachments: false,
      })),
    ),
  );
});
afterEach(async () => {
  await Effect.runPromise(closeMailboxes);
  forgetPendingLabels();
  db.close();
});

it("keeps a successful copy, reverts a refusal and waits for both before the next change", async () => {
  const copied = gate(),
    release = gate();
  const first = Effect.runPromise(
    settleLabelWrite(
      "gmail:modifyMessage",
      mailboxSession("me"),
      ["a", "b"],
      [],
      ["UNREAD"],
      (id) =>
        id === "a"
          ? Effect.fail(new Error("refused"))
          : attempt(async () => {
              copied.resolve();
              await release.promise;
            }),
    ),
  ).catch((error) => error);
  await copied.promise;
  const next = vi.fn();
  const second = Effect.runPromise(
    settleLabelWrite(
      "gmail:modifyMessage",
      mailboxSession("me"),
      ["a"],
      ["STARRED"],
      [],
      Effect.sync(next),
    ),
  );
  await Effect.runPromise(Effect.yieldNow);
  expect(next).not.toHaveBeenCalled();
  release.resolve();
  expect(await first).toEqual(new Error("refused"));
  await second;
  expect(await Effect.runPromise(getMessageLabelIds("me", "a"))).toContain("UNREAD");
  expect(await Effect.runPromise(getMessageLabelIds("me", "a"))).toContain("STARRED");
  expect(await Effect.runPromise(getMessageLabelIds("me", "b"))).not.toContain("UNREAD");
});
it("takes the second snapshot after rolling back a failed earlier edit", async () => {
  const started = gate(),
    release = gate();
  const edit = (write: Effect.Effect<void, Error>) =>
    Effect.runPromise(
      settleLabelWrite("gmail:modifyMessage", mailboxSession("me"), ["a"], [], ["UNREAD"], write),
    );
  const first = edit(
    attempt(async () => {
      started.resolve();
      await release.promise;
      throw new Error("offline");
    }),
  );
  await started.promise;
  const second = edit(Effect.void);
  release.resolve();
  await expect(first).rejects.toThrow("offline");
  await second;
  expect(await Effect.runPromise(getMessageLabelIds("me", "a"))).not.toContain("UNREAD");
});
it("doesn't roll back a confirmed trash if the refresh went offline", async () => {
  provider.trashMessage.mockResolvedValueOnce(undefined);
  provider.getSummaries.mockRejectedValueOnce(new Error("offline"));
  await expect(
    Effect.runPromise(changes.trashMessage({ accountId: "me", messageId: "a" })),
  ).resolves.toMatchObject({ ok: true });
  expect(await Effect.runPromise(getMessageLabelIds("me", "a"))).toContain("TRASH");
  expect(hasPendingLabelWrites("me")).toBe(true);
  await Effect.runPromise(removeAccountData("me"));
  expect(hasPendingLabelWrites("me")).toBe(false);
});
it("rolls back every message if SQLite cannot apply the entire change", async () => {
  db.exec(
    "CREATE TRIGGER refusal BEFORE UPDATE ON messages WHEN new.id='b' BEGIN SELECT RAISE(ABORT,'disk full'); END;",
  );
  await expect(
    Effect.runPromise(
      applyLabelChanges(
        "me",
        ["a", "b"].map((id) => ({ id, add: ["STARRED"], remove: [] })),
      ),
    ),
  ).rejects.toThrow("disk full");
  for (const id of ["a", "b"])
    expect(await Effect.runPromise(getMessageLabelIds("me", id))).not.toContain("STARRED");
});

it("discards old rollbacks and queued writes after the same address reconnects", async () => {
  const started = gate(),
    release = gate();
  const edit = (operation: Effect.Effect<unknown, Error>) =>
    Effect.runPromiseExit(
      settleLabelWrite(
        "gmail:modifyMessage",
        mailboxSession("me"),
        ["a"],
        [],
        ["UNREAD"],
        operation,
      ),
    );
  const first = edit(
    attempt(async () => {
      started.resolve();
      await release.promise;
      throw new Error("Old account refused");
    }),
  );
  await started.promise;
  const queued = vi.fn();
  const second = edit(Effect.sync(queued));
  await Effect.runPromise(closeMailbox("me"));
  await Effect.runPromise(removeAccountData("me"));
  await Effect.runPromise(
    upsertMessages("me", [
      {
        id: "a",
        threadId: "other",
        labelIds: ["INBOX"],
        unread: false,
        starred: false,
        hasAttachments: false,
        date: 2,
        subject: "New",
        snippet: "",
        fromName: "",
        fromEmail: "",
        to: "",
      },
    ]),
  );
  release.resolve();
  await Promise.all([first, second]);
  expect(queued).not.toHaveBeenCalled();
  expect(await Effect.runPromise(getMessageLabelIds("me", "a"))).toEqual(["INBOX"]);
  expect(hasPendingLabelWrites("me")).toBe(false);
});

it("doesn't refresh metadata from a replacement mailbox after trashing", async () => {
  const started = gate(),
    release = gate();
  provider.trashMessage.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
  });
  provider.getSummaries.mockClear();
  const trash = Effect.runPromiseExit(changes.trashMessage({ accountId: "me", messageId: "a" }));
  await started.promise;
  await Effect.runPromise(closeMailbox("me"));
  release.resolve();
  await trash;
  expect(provider.getSummaries).not.toHaveBeenCalled();
});

it.each(["refused", "accepted"])(
  "does not apply an old label rename (%s) after reconnect",
  async (outcome) => {
    const started = gate(),
      release = gate();
    const label = { id: "folder", name: "Original", type: "user" as const, unread: 0, total: 0 };
    await Effect.runPromise(putLabel("me", label));
    provider.updateLabel.mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      if (outcome === "refused") throw new Error("Old account refused");
    });
    provider.listLabels.mockResolvedValue([{ ...label, name: "Renamed" }]);
    const rename = Effect.runPromiseExit(
      labels.updateLabel({ accountId: "me", labelId: label.id, name: "Renamed" }),
    );
    await started.promise;
    expect(await Effect.runPromise(getLabels("me"))).toContainEqual(
      expect.objectContaining({ name: "Renamed" }),
    );
    await Effect.runPromise(closeMailbox("me"));
    await Effect.runPromise(removeAccountData("me"));
    await Effect.runPromise(putLabel("me", { ...label, name: "New account" }));
    release.resolve();
    await rename;
    expect(await Effect.runPromise(getLabels("me"))).toContainEqual(
      expect.objectContaining({ name: "New account" }),
    );
  },
);
