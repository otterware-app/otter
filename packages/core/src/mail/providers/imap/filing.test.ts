import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { setPlatform, type Platform } from "../../../runtime/platform.ts";
import { gate } from "../../../test/gate.ts";
import { closeMailbox, mailboxSession } from "../../session.ts";
import { send, sendDraft } from "./send.ts";

const accountId = "imap:me@example.test";
const mail = { to: "team@example.test", subject: "Team", body: "Hello" };

const fake = vi.hoisted(() => ({
  sendMail: vi.fn(async () => {}),
  withImap: vi.fn(async (_id: string, run: (client: unknown) => Promise<unknown>) => run({})),
  ensureFolder: vi.fn(async () => ({ path: "Sent" })),
  append: vi.fn(async () => {}),
}));
vi.mock("../../protocols/index.ts", async (actual) => ({
  ...(await actual<object>()),
  sendMail: fake.sendMail,
}));
vi.mock("../../accounts/account-store.ts", () => ({
  getAccount: async () => ({ id: accountId, name: "Me", email: "me@example.test" }),
}));
vi.mock("./connection.ts", async (actual) => ({
  ...(await actual<object>()),
  accessFor: async () => ({ settings: { smtp: {} }, password: "fake" }),
  withImap: fake.withImap,
}));
vi.mock("./folders.ts", async (actual) => ({
  ...(await actual<object>()),
  foldersOf: async () => ({ withRole: () => undefined }),
  ensureFolder: fake.ensureFolder,
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  fake.withImap.mockImplementation(async (_id, run) => run({ append: fake.append }));
  setPlatform({ log: vi.fn() } as unknown as Platform);
});

afterEach(async () => {
  await closeMailbox(accountId);
  vi.useRealTimers();
});

it("checks for the server copy twice before filing a sent message", async () => {
  await send(accountId, mail);
  expect(fake.sendMail).toHaveBeenCalledOnce();
  expect(fake.withImap).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5000);
  expect(fake.withImap).toHaveBeenCalledTimes(3);
  expect(fake.append).toHaveBeenCalledOnce();
});

it("removes pending checks before the same address reconnects", async () => {
  await send(accountId, mail);
  await closeMailbox(accountId);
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
  const result = sendDraft(accountId, "<draft@example.test>", mail);
  await started.promise;
  await closeMailbox(accountId);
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
  await send(accountId, mail);
  await vi.advanceTimersByTimeAsync(5000);
  expect(fake.ensureFolder).toHaveBeenCalledOnce();
  await closeMailbox(accountId);
  ready.resolve();
  await vi.advanceTimersByTimeAsync(1);
  expect(fake.append).not.toHaveBeenCalled();
});
