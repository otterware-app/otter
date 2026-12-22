import * as Effect from "effect/Effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { setPlatform, type Platform } from "@otter/runtime/platform";
import { gate, answering } from "@otter/runtime/testing";
import { closeMailbox, mailboxSession } from "@otter/runtime/connections/session";
import { SmtpError } from "../../protocols/index.ts";
import { DraftChanged, SendUncertain } from "../provider.ts";
import { deleteDraft, saveDraft, send, sendDraft } from "./send.ts";

const accountId = "imap:me@example.test";
const mail = { to: "team@example.test", subject: "Team", body: "Hello" };

const fake = vi.hoisted(() => ({
  withRole: vi.fn((): { path: string } | undefined => undefined),
  sendMail: vi.fn(async () => {}),
  withImap: vi.fn(async (_id: string, run: (client: unknown) => Promise<unknown>) => run({})),
  ensureFolder: vi.fn(async () => ({ path: "Sent" })),
  append: vi.fn(async () => {}),
}));
vi.mock("../../protocols/index.ts", async (actual) => ({
  ...(await actual<object>()),
  sendMail: answering(fake.sendMail),
}));
vi.mock("@otter/runtime/connections/account-store", () => ({
  getAccount: () => Effect.succeed({ id: accountId, name: "Me", email: "me@example.test" }),
}));
vi.mock("../../storage/mail-store.ts", () => ({
  getMessageIdsByHeader: () => Effect.sync(() => []),
  deleteMessage: vi.fn().mockReturnValue(Effect.void),
}));
vi.mock("./connection.ts", async (actual) => {
  const { answering } = await import("@otter/runtime/testing");
  return {
    ...(await actual<object>()),
    imapAccess: () =>
      Effect.succeed({ settings: { smtp: {} }, password: "fake", current: () => true }),
    useImapClient: (id: string, use: (client: unknown) => Effect.Effect<unknown, Error>) =>
      answering(fake.withImap)(id, (client) => Effect.runPromise(use(client))),
  };
});
vi.mock("./folders.ts", async (actual) => ({
  ...(await actual<object>()),
  foldersOf: () => Effect.succeed({ withRole: fake.withRole }),
  ensureFolder: () => Effect.promise(() => fake.ensureFolder()),
}));

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  vi.clearAllMocks();
  fake.withImap.mockImplementation(async (_id, run) => run({ append: answering(fake.append) }));
  setPlatform({ log: vi.fn() } as unknown as Platform);
});

afterEach(async () => {
  await Effect.runPromise(closeMailbox(accountId));
  vi.useRealTimers();
});

function draftMailbox(versions: number[], uidValidity = 1) {
  const draftId = "<draft@example.test>";
  const store = vi.fn(() => Effect.void);
  fake.withImap.mockImplementation(async (_id, run) =>
    run({
      mailbox: { path: "Drafts", uidValidity },
      append: () => Effect.succeed({ uidValidity: 1, uid: 2 }),
      search: () => Effect.succeed(versions),
      fetch: () =>
        Effect.succeed(versions.map((uid) => ({ uid, envelope: { messageId: draftId } }))),
      store,
      has: () => true,
      expunge: () => Effect.void,
    }),
  );
  return { draftId, store };
}

it("leaves all versions alone when another IMAP client has appended a newer draft", async () => {
  const { draftId, store } = draftMailbox([2, 3]);
  fake.withRole.mockReturnValueOnce({ path: "Drafts" });
  await expect(
    Effect.runPromise(deleteDraft(accountId, draftId, "1:2:Drafts")),
  ).rejects.toBeInstanceOf(DraftChanged);
  expect(store).not.toHaveBeenCalled();
});

it("keeps a later IMAP draft while SMTP accepts the outgoing version", async () => {
  const { draftId, store } = draftMailbox([2, 3]);
  fake.withRole.mockReturnValueOnce({ path: "Drafts" });
  await Effect.runPromise(sendDraft(accountId, draftId, mail, { expectRevision: "1:2:Drafts" }));
  expect(fake.sendMail).toHaveBeenCalledOnce();
  expect(store).not.toHaveBeenCalled();
});

it.each([
  { reason: "a newer append", versions: [1, 2, 3], validity: 1 },
  { reason: "a changed UIDVALIDITY", versions: [1, 2], validity: 2 },
])("never expunges another draft after $reason", async ({ versions, validity }) => {
  const { draftId, store } = draftMailbox(versions, validity);
  fake.ensureFolder.mockResolvedValueOnce({ path: "Drafts" });
  await expect(
    Effect.runPromise(saveDraft(accountId, { ...mail, draftId, expectRevision: "1:1:Drafts" })),
  ).rejects.toBeInstanceOf(DraftChanged);
  expect(store).not.toHaveBeenCalled();
});

it("keeps the draft of a send that may have gone, and lets a refused one be sent again", async () => {
  const draftId = "<draft@example.test>";
  fake.sendMail.mockRejectedValueOnce(new SmtpError("Lost", "network", { uncertain: true }));
  await expect(Effect.runPromise(sendDraft(accountId, draftId, mail))).rejects.toBeInstanceOf(
    SendUncertain,
  );
  const refused = new SmtpError("Lost", "network");
  fake.sendMail.mockRejectedValueOnce(refused);
  await expect(Effect.runPromise(sendDraft(accountId, draftId, mail))).rejects.toBe(refused);
  expect(fake.append).not.toHaveBeenCalled();
});

it("checks for the server copy twice before filing a sent message", async () => {
  await Effect.runPromise(send(accountId, mail));
  expect(fake.sendMail).toHaveBeenCalledOnce();
  expect(fake.withImap).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5000);
  expect(fake.withImap).toHaveBeenCalledTimes(3);
  expect(fake.append).toHaveBeenCalledOnce();
});

it("removes pending checks before the same address reconnects", async () => {
  await Effect.runPromise(send(accountId, mail));
  await Effect.runPromise(closeMailbox(accountId));
  mailboxSession(accountId);
  await vi.advanceTimersByTimeAsync(5000);
  expect(fake.withImap).not.toHaveBeenCalled();
  expect(fake.append).not.toHaveBeenCalled();
});

it("doesn't file into a replacement account after an SMTP reply arrives late", async () => {
  const started = gate(),
    release = gate();
  fake.sendMail.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
  });
  const result = Effect.runPromise(sendDraft(accountId, "<draft@example.test>", mail));
  await started.promise;
  await Effect.runPromise(closeMailbox(accountId));
  mailboxSession(accountId);
  release.resolve();
  await result;
  await vi.advanceTimersByTimeAsync(5000);
  expect(fake.withImap).not.toHaveBeenCalled();
  expect(fake.append).not.toHaveBeenCalled();
});

it("stops an in-flight filing before APPEND when the mailbox is closed", async () => {
  const ready = gate();
  fake.ensureFolder.mockImplementationOnce(async () => {
    await ready.promise;
    return { path: "Sent" };
  });
  await Effect.runPromise(send(accountId, mail));
  await vi.advanceTimersByTimeAsync(5000);
  expect(fake.ensureFolder).toHaveBeenCalledOnce();
  await Effect.runPromise(closeMailbox(accountId));
  ready.resolve();
  await vi.advanceTimersByTimeAsync(1);
  expect(fake.append).not.toHaveBeenCalled();
});
