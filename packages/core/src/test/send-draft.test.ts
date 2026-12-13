import { DatabaseSync } from "node:sqlite";
import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { DEMO_OUTLOOK_ACCOUNT } from "@otter/shared/demo-mailboxes";
import type { SendMessageParams } from "@otter/contracts/mail-operations";

import { demoMicrosoftAuth, installFakeOutlook } from "../fake/outlook.ts";
import { listAccounts } from "../mail/accounts/account-store.ts";
import { drafts } from "../mail/operations/drafts.ts";
import { delivery } from "../mail/operations/send.ts";
import { graph } from "../mail/providers/outlook/graph.ts";
import { messagePath, type ApiMessage } from "../mail/providers/outlook/messages.ts";
import { outlookProvider } from "../mail/providers/outlook/index.ts";
import { gmailProvider } from "../mail/providers/gmail/index.ts";
import { imapProvider } from "../mail/providers/imap/index.ts";
import { SendUncertain } from "../mail/providers/provider.ts";
import { closeMailboxes } from "../mail/session.ts";
import { listSchedules } from "../mail/sync/mail-schedule.ts";
import { setPlatform, type Platform } from "../runtime/platform.ts";
import { drainWrites } from "../runtime/writes.ts";

vi.mock("../mail/sync/notifier.ts", () => ({ updateDockBadge: () => {} }));

const accountId = DEMO_OUTLOOK_ACCOUNT.email;
const account = { id: accountId, email: accountId, name: "Me", provider: "outlook" };
const accounts = [
  account,
  { ...account, id: "gmail", provider: "gmail" },
  { ...account, id: "imap", provider: "imap" },
];
const local = {
  accountId,
  sessionKey: "composer",
  to: "team@example.test",
  cc: "copy@example.test",
  bcc: "private@example.test",
  subject: "Plans",
  body: "The original",
  attachments: [{ name: "notes.txt", mimeType: "text/plain", base64: "YWJj", size: 3 }],
};
const remote = {
  ...local,
  to: "other@example.test",
  cc: "",
  bcc: "",
  body: "Edited elsewhere",
  attachments: [{ ...local.attachments[0], base64: "eHl6" }],
};
const send = (patch: Partial<SendMessageParams> = {}) =>
  Effect.runPromise(delivery.sendMessage({ ...local, ...patch }));

let database: DatabaseSync;
let host: Platform;
let fake: typeof fetch;
beforeEach(async () => {
  database = new DatabaseSync(":memory:");
  const files: Platform["files"] = {
    read: async (name) =>
      name === "accounts.json" ? new TextEncoder().encode(JSON.stringify(accounts)) : null,
    write: async () => {},
    remove: async () => {},
    list: async () => [],
  };
  host = {
    database: () => database,
    log: vi.fn(),
    broadcast: vi.fn(),
    files,
    microsoft: demoMicrosoftAuth(),
    asyncContext: () => ({ get: () => undefined }),
  } as unknown as Platform;
  setPlatform(host);
  vi.stubGlobal("fetch", async () => {
    throw new Error("Unmocked request");
  });
  await installFakeOutlook(files);
  fake = fetch;
  await listAccounts();
  await outlookProvider.listLabels(accountId);
});

afterEach(async () => {
  await Effect.runPromise(drainWrites);
  await closeMailboxes();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  database.close();
});

async function save() {
  const saved = await Effect.runPromise(drafts.saveDraft(local));
  if ("conflict" in saved || "gone" in saved || !saved.revision) throw new Error("Draft not saved");
  return { draftId: saved.draftId, revision: saved.revision };
}

async function checkMessage(id: string, expected: typeof local) {
  const path = messagePath(id);
  const message = await graph<ApiMessage>(accountId, path);
  const files = await graph<{ value: { name: string; contentBytes: string }[] }>(
    accountId,
    path + "/attachments",
  );
  for (const [field, address] of [
    ["toRecipients", expected.to],
    ["ccRecipients", expected.cc],
    ["bccRecipients", expected.bcc],
  ] as const) {
    expect(message[field]?.map((r) => r.emailAddress?.address)).toEqual(address ? [address] : []);
  }
  expect(files.value.map((file) => [file.name, file.contentBytes])).toEqual(
    expected.attachments.map((file) => [file.name, file.base64]),
  );
  return message;
}

it("sends the local recipients and bytes after a conflicting remote attachment failed to load", async () => {
  const { draftId, revision } = await save();
  const changed = await outlookProvider.saveDraft(accountId, { ...remote, draftId });
  expect(
    await Effect.runPromise(drafts.saveDraft({ ...local, draftId, expectRevision: revision })),
  ).toMatchObject({ conflict: true, revision: changed.revision });
  const result = await send({ draftId });
  if (result.status !== "sent" || !result.messageId) throw new Error("No submitted message");
  expect((await checkMessage(result.messageId, local)).isDraft).toBe(false);
  expect((await checkMessage(draftId, remote)).isDraft).toBe(true);
  expect(
    await Effect.runPromise(
      drafts.saveDraft({
        ...remote,
        sessionKey: "another-editor",
        draftId,
        expectRevision: changed.revision,
      }),
    ),
  ).toMatchObject({ draftId, messageId: draftId });
  expect(await send({ draftId, sessionKey: "duplicate" })).toEqual(result);
});

it.each([false, true])(
  "blocks a stale explicit revision before submission (scheduled %s)",
  async (later) => {
    const { draftId, revision } = await save();
    await outlookProvider.saveDraft(accountId, { ...remote, draftId });
    const sending = vi.spyOn(globalThis, "fetch");
    await expect(
      send({
        draftId,
        expectRevision: revision,
        scheduledAt: later ? Date.now() + 60_000 : undefined,
      }),
    ).rejects.toThrow(/draft.*changed/i);
    expect(sending.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    expect((await checkMessage(draftId, remote)).isDraft).toBe(true);
    expect(listSchedules()).toEqual([]);
  },
);

it("preserves an edit made between checking a revision and submitting a saved draft", async () => {
  const { draftId, revision } = await save();
  vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    if (input.endsWith("/send")) await outlookProvider.saveDraft(accountId, { ...remote, draftId });
    return fake(input, init);
  });
  const result = await send({ draftId, expectRevision: revision });
  if (result.status !== "sent" || !result.messageId) throw new Error("No submitted message");
  expect((await checkMessage(result.messageId, local)).isDraft).toBe(false);
  expect((await checkMessage(draftId, remote)).isDraft).toBe(true);
});

it("keeps the provider id protected across restart if SQLite cannot save the review", async () => {
  const draft = await outlookProvider.saveDraft(accountId, local);
  listSchedules();
  database.exec(
    "CREATE TRIGGER refusal BEFORE INSERT ON mail_schedule BEGIN SELECT RAISE(ABORT,'disk full'); END;",
  );
  vi.spyOn(outlookProvider, "send").mockRejectedValueOnce(
    new SendUncertain({ draftId: draft.draftId }),
  );
  expect(await send()).toEqual({ status: "uncertain" });
  expect(listSchedules()).toEqual([]);
  await closeMailboxes();
  setPlatform({ ...host });
  await listAccounts();
  const reopened = { sessionKey: "reopened", draftId: draft.draftId };
  expect(await Effect.runPromise(drafts.saveDraft({ ...local, ...reopened }))).toMatchObject({
    gone: true,
  });
  expect(await send({ sessionKey: reopened.sessionKey })).toEqual({ status: "uncertain" });
  expect(await send(reopened)).toEqual({ status: "uncertain" });
  expect((await checkMessage(draft.draftId, local)).isDraft).toBe(true);
});

it.each([gmailProvider, imapProvider])(
  "checks missing or stale $kind drafts before any write",
  async (provider) => {
    const version = vi
      .spyOn(provider, "getDraftVersion")
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce("remote");
    const submit = vi.spyOn(provider, "send").mockResolvedValue({});
    const submitDraft = vi.spyOn(provider, "sendDraft").mockResolvedValue({});
    const save = vi.spyOn(provider, "saveDraft").mockResolvedValue({ draftId: "draft" });
    const source = { accountId: provider.kind, draftId: "draft", expectRevision: "local" };
    await expect(send(source)).rejects.toThrow(/draft.*changed/i);
    await expect(send({ ...source, scheduledAt: Date.now() + 60_000 })).rejects.toThrow(
      /draft.*changed/i,
    );
    expect(version).toHaveBeenCalledTimes(2);
    expect(submit).not.toHaveBeenCalled();
    expect(submitDraft).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(listSchedules()).toEqual([]);
  },
);
