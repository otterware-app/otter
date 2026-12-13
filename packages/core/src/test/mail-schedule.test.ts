import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { gate } from "./gate.ts";
import type { Platform, SqlDatabase } from "../runtime/platform.ts";
import type { MessageSummary } from "@otter/contracts/mail-model";

const mocks = vi.hoisted(() => ({
  capabilities: { archiveFolder: false },
  send: vi.fn(),
  saveDraft: vi.fn(),
  getDraftVersion: vi.fn(),
  getSummaries: vi.fn(),
  modifyThread: vi.fn(),
  modifyMessage: vi.fn(),
  getAccount: vi.fn(),
  broadcast: vi.fn(),
}));
const held = vi.hoisted(() => ({ scheduleSend: vi.fn(), cancelScheduledSend: vi.fn() }));
vi.mock("../mail/providers/index.ts", () => ({
  providerFor: (accountId: string) => (accountId === "outlook" ? { ...mocks, ...held } : mocks),
  capabilitiesOf: () => mocks.capabilities,
}));
vi.mock("../mail/accounts/account-store.ts", () => ({ getAccount: mocks.getAccount }));
vi.mock("../mail/sync/notifier.ts", () => ({ updateDockBadge: () => {} }));
let database: DatabaseSync;
let schedule: typeof import("../mail/sync/mail-schedule.ts");
let store: typeof import("../mail/storage/mail-store.ts");
const mail = {
  to: "you@example.com",
  subject: "Later",
  body: "Hello",
  bodyHtml: "<b>Hello</b>",
  inReplyTo: "reply-id",
  attachments: [{ name: "file.txt", mimeType: "text/plain", size: 1, base64: "YQ==" }],
};
const row = (id: string, labels: string[]): MessageSummary => ({
  id,
  threadId: "thread",
  subject: "Later",
  fromEmail: "you@example.com",
  fromName: "You",
  to: "me@example.com",
  snippet: "Hello",
  date: 1,
  unread: false,
  starred: false,
  labelIds: labels,
  hasAttachments: false,
});

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-02T12:00:00Z"));
  database = new DatabaseSync(":memory:");
  const { setPlatform } = await import("../runtime/platform.ts");
  setPlatform({
    database: () => database as unknown as SqlDatabase,
    broadcast: mocks.broadcast,
    onResume: () => () => {},
    log: () => {},
  } as unknown as Platform);
  schedule = await import("../mail/sync/mail-schedule.ts");
  store = await import("../mail/storage/mail-store.ts");
  mocks.capabilities.archiveFolder = false;
  mocks.getAccount.mockResolvedValue({ id: "me" });
  mocks.send.mockResolvedValue({});
  mocks.getSummaries.mockResolvedValue([]);
  mocks.saveDraft.mockResolvedValue({ draftId: "draft" });
  held.scheduleSend.mockResolvedValue({ messageId: "held" });
  held.cancelScheduledSend.mockResolvedValue("cancelled");
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  database.close();
});

describe("persistent mail scheduling", () => {
  it("sends only when due, with replies and attachments intact, even with concurrent ticks", async () => {
    await schedule.scheduleSend("me", mail, Date.now() + 60_000);
    await schedule.processSchedules();
    expect(mocks.send).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 60_000);
    await Promise.all([schedule.processSchedules(), schedule.processSchedules()]);
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith("me", mail);
    expect(schedule.listSchedules()).toEqual([]);
  });
  it("loads overdue work from the durable queue after restarting the service", async () => {
    await schedule.scheduleSend("me", mail, Date.now() + 60_000);
    vi.resetModules();
    const { setPlatform } = await import("../runtime/platform.ts");
    setPlatform({
      database: () => database as unknown as SqlDatabase,
      broadcast: mocks.broadcast,
    } as unknown as Platform);
    const restarted = await import("../mail/sync/mail-schedule.ts");
    vi.setSystemTime(Date.now() + 120_000);
    await restarted.processSchedules();
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith("me", mail);
    expect(restarted.listSchedules()).toEqual([]);
  });
  it("rejects invalid and past times", async () => {
    for (const time of [NaN, Infinity, Date.now(), Date.now() - 1])
      await expect(schedule.scheduleSend("me", mail, time)).rejects.toThrow("future");
    expect(schedule.listSchedules()).toEqual([]);
  });
  it("does not retry an uncertain delivery", async () => {
    mocks.send.mockRejectedValue(new Error("Connection lost"));
    await schedule.scheduleSend("me", mail, Date.now() + 1);
    vi.setSystemTime(Date.now() + 2);
    await schedule.processSchedules();
    await schedule.processSchedules();
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(schedule.listSchedules()[0]).toMatchObject({
      state: "failed",
      error: "Connection lost",
    });
  });
  it("cancels into Drafts without sending, even if mirroring fails", async () => {
    mocks.saveDraft.mockResolvedValue({ draftId: "draft", messageId: "new-draft" });
    mocks.getSummaries.mockRejectedValue(new Error("Offline"));
    await schedule.scheduleSend("me", mail, Date.now() + 1);
    await schedule.cancelSchedule(schedule.listSchedules()[0].id);
    vi.setSystemTime(Date.now() + 2);
    await schedule.processSchedules();
    expect(mocks.saveDraft).toHaveBeenCalledExactlyOnceWith("me", mail);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(schedule.listSchedules()).toEqual([]);
  });
  it("retains the payload when restoring to Drafts fails", async () => {
    mocks.saveDraft.mockRejectedValue(new Error("Offline"));
    await schedule.scheduleSend("me", mail, Date.now() + 1);
    await expect(schedule.cancelSchedule(schedule.listSchedules()[0].id)).rejects.toThrow(
      "Offline",
    );
    expect(schedule.listSchedules()[0].state).toBe("failed");
    expect(
      JSON.parse(String(database.prepare("SELECT payload FROM mail_schedule").get()!.payload)),
    ).toEqual(mail);
  });
  it("honors cancellation while a due tick is looking up the account", async () => {
    let release!: (account: { id: string }) => void;
    mocks.getAccount.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    mocks.saveDraft.mockRejectedValue(new Error("Offline"));
    await schedule.scheduleSend("me", mail, Date.now() + 1);
    vi.setSystemTime(Date.now() + 2);
    const tick = schedule.processSchedules();
    await expect(schedule.cancelSchedule(schedule.listSchedules()[0].id)).rejects.toThrow(
      "Offline",
    );
    release({ id: "me" });
    await tick;
    expect(mocks.send).not.toHaveBeenCalled();
    expect(schedule.listSchedules()[0].state).toBe("failed");
  });
  it("never sends queued mail for a removed account", async () => {
    mocks.getAccount.mockResolvedValue(null);
    await schedule.scheduleSend("me", mail, Date.now() + 1);
    vi.setSystemTime(Date.now() + 2);
    await schedule.processSchedules();
    expect(mocks.send).not.toHaveBeenCalled();
    expect(schedule.listSchedules()).toEqual([]);
  });
  it("recovers interrupted claims without resending them on restart", async () => {
    await schedule.scheduleSend("me", mail, Date.now() + 1);
    database.prepare("UPDATE mail_schedule SET state = 'running'").run();
    vi.setSystemTime(Date.now() + 2);
    schedule.recoverSchedules();
    await schedule.processSchedules();
    expect(schedule.listSchedules()[0]).toMatchObject({ state: "failed" });
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it("archives snoozed conversations and restores received mail, leaving Sent and Trash alone", async () => {
    store.upsertMessages("me", [row("received", ["INBOX"]), row("reply", ["SENT"])]);
    await schedule.snoozeThread("me", "thread", Date.now() + 1);
    expect(store.getMessageLabelIds("me", "received")).not.toContain("INBOX");
    expect(mocks.modifyThread).toHaveBeenCalledWith("me", "thread", { removeLabelIds: ["INBOX"] });
    mocks.getSummaries.mockResolvedValue([
      row("received", []),
      row("reply", ["SENT"]),
      row("trashed", ["TRASH"]),
    ]);
    vi.setSystemTime(Date.now() + 2);
    await schedule.processSchedules();
    expect(mocks.modifyMessage).toHaveBeenCalledExactlyOnceWith("me", "received", {
      addLabelIds: ["INBOX"],
    });
    expect(store.getMessageLabelIds("me", "received")).toContain("INBOX");
    expect(schedule.listSchedules()).toEqual([]);
  });
  it("snoozes into the Archive where it's a folder (Outlook, IMAP), and wakes back out of it", async () => {
    mocks.capabilities.archiveFolder = true;
    store.upsertMessages("me", [row("received", ["INBOX"]), row("reply", ["SENT"])]);
    await schedule.snoozeThread("me", "thread", Date.now() + 1);
    expect(store.getMessageLabelIds("me", "received")).toEqual(["ARCHIVE"]);
    expect(store.getMessageLabelIds("me", "reply")).toEqual(["SENT"]);
    mocks.getSummaries.mockResolvedValue([row("received", ["ARCHIVE"]), row("reply", ["SENT"])]);
    vi.setSystemTime(Date.now() + 2);
    await schedule.processSchedules();
    expect(mocks.modifyMessage).toHaveBeenCalledExactlyOnceWith("me", "received", {
      addLabelIds: ["INBOX"],
    });
    expect(store.getMessageLabelIds("me", "received")).toEqual(["INBOX"]);
  });
  it("returns a snoozed email sent to yourself to the inbox", async () => {
    store.upsertMessages("me", [row("self", ["SENT", "INBOX"])]);
    await schedule.snoozeThread("me", "thread", Date.now() + 60_000);
    mocks.getSummaries.mockResolvedValue([row("self", ["SENT"])]);
    await schedule.cancelSchedule(schedule.listSchedules()[0].id);
    expect(mocks.modifyMessage).toHaveBeenCalledExactlyOnceWith("me", "self", {
      addLabelIds: ["INBOX"],
    });
  });
  it("prevents overlapping snoozes and supports waking early", async () => {
    store.upsertMessages("me", [row("received", ["INBOX"])]);
    await schedule.snoozeThread("me", "thread", Date.now() + 60_000);
    await expect(schedule.snoozeThread("me", "thread", Date.now() + 90_000)).rejects.toThrow(
      "already snoozed",
    );
    mocks.getSummaries.mockResolvedValue([row("received", [])]);
    await schedule.cancelSchedule(schedule.listSchedules()[0].id);
    expect(mocks.modifyMessage).toHaveBeenCalledTimes(1);
    expect(schedule.listSchedules()).toEqual([]);
  });
  it("keeps a failed archive recoverable", async () => {
    store.upsertMessages("me", [row("received", ["INBOX"])]);
    mocks.modifyThread.mockRejectedValue(new Error("Offline"));
    await expect(schedule.snoozeThread("me", "thread", Date.now() + 60_000)).rejects.toThrow(
      "Offline",
    );
    expect(schedule.listSchedules()[0].state).toBe("failed");
    expect(store.getMessageLabelIds("me", "received")).toContain("INBOX");
  });

  it("hands sends to a server that holds them, and never sends them here", async () => {
    await schedule.scheduleSend("outlook", mail, Date.now() + 60_000);
    expect(held.scheduleSend).toHaveBeenCalledExactlyOnceWith(
      "outlook",
      mail,
      Date.now() + 60_000,
      undefined,
    );
    expect(schedule.listSchedules()[0]).toMatchObject({ state: "pending", onServer: true });
    vi.setSystemTime(Date.now() + 60_000);
    await schedule.processSchedules();
    expect(mocks.send).not.toHaveBeenCalled();
    expect(schedule.listSchedules()).toEqual([]);
  });
  it("queues nothing when the server refuses the send", async () => {
    held.scheduleSend.mockRejectedValue(new Error("Offline"));
    await expect(schedule.scheduleSend("outlook", mail, Date.now() + 60_000)).rejects.toThrow(
      "Offline",
    );
    expect(schedule.listSchedules()).toEqual([]);
  });
  it("cancels a held send on the server, then restores it to Drafts", async () => {
    await schedule.scheduleSend("outlook", mail, Date.now() + 60_000);
    expect(await schedule.cancelSchedule(schedule.listSchedules()[0].id)).toBe("cancelled");
    expect(held.cancelScheduledSend).toHaveBeenCalledExactlyOnceWith("outlook", "held");
    expect(mocks.saveDraft).toHaveBeenCalledExactlyOnceWith("outlook", mail);
    expect(schedule.listSchedules()).toEqual([]);
  });
  it("says when the server already sent it, restoring nothing", async () => {
    held.cancelScheduledSend.mockResolvedValue("sent");
    await schedule.scheduleSend("outlook", mail, Date.now() + 60_000);
    expect(await schedule.cancelSchedule(schedule.listSchedules()[0].id)).toBe("sent");
    expect(mocks.saveDraft).not.toHaveBeenCalled();
    expect(schedule.listSchedules()).toEqual([]);
  });
  it("only restores the draft when retrying a cancel the server already took", async () => {
    mocks.saveDraft.mockRejectedValueOnce(new Error("Offline"));
    await schedule.scheduleSend("outlook", mail, Date.now() + 60_000);
    await expect(schedule.cancelSchedule(schedule.listSchedules()[0].id)).rejects.toThrow(
      "Offline",
    );
    expect(schedule.listSchedules()[0]).toMatchObject({ state: "failed", onServer: false });
    await schedule.cancelSchedule(schedule.listSchedules()[0].id);
    expect(held.cancelScheduledSend).toHaveBeenCalledTimes(1);
    expect(mocks.saveDraft).toHaveBeenCalledTimes(2);
    expect(schedule.listSchedules()).toEqual([]);
  });
  it("keeps a send that may have gone for review, and restores it beside its draft, never twice", async () => {
    schedule.holdForReview("me", mail, "draft");
    expect(schedule.listSchedules()).toMatchObject([
      {
        kind: "send",
        state: "failed",
        error: "May have been sent. Check Sent before sending again.",
      },
    ]);
    vi.setSystemTime(Date.now() + 60_000);
    await schedule.processSchedules();
    expect(mocks.send).not.toHaveBeenCalled();

    mocks.getDraftVersion.mockResolvedValue("draft-message");
    expect(await schedule.cancelSchedule(schedule.listSchedules()[0].id)).toBe("cancelled");
    expect(mocks.getDraftVersion).toHaveBeenCalledWith("me", "draft");
    expect(mocks.saveDraft).not.toHaveBeenCalled();

    schedule.holdForReview("me", mail, "draft");
    mocks.getDraftVersion.mockResolvedValue(null);
    await schedule.cancelSchedule(schedule.listSchedules()[0].id);
    expect(mocks.saveDraft).toHaveBeenCalledExactlyOnceWith("me", mail);
    expect(schedule.listSchedules()).toEqual([]);
  });
  it("keeps sends queued before servers held them", async () => {
    database.exec(`CREATE TABLE mail_schedule (
      id TEXT PRIMARY KEY, accountId TEXT NOT NULL, kind TEXT NOT NULL,
      dueAt INTEGER NOT NULL, state TEXT NOT NULL, subject TEXT NOT NULL,
      threadId TEXT, payload TEXT, error TEXT
    )`);
    database
      .prepare(
        "INSERT INTO mail_schedule VALUES ('old', 'me', 'send', ?, 'pending', 'Later', NULL, ?, NULL)",
      )
      .run(Date.now() + 1, JSON.stringify(mail));
    expect(schedule.listSchedules()[0]).toMatchObject({ id: "old", onServer: false });
    vi.setSystemTime(Date.now() + 2);
    await schedule.processSchedules();
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith("me", mail);
  });
});

async function reconnect(accountId: string) {
  const { closeMailbox, mailboxSession } = await import("../mail/session.ts");
  schedule.removeAccountSchedules(accountId);
  await closeMailbox(accountId);
  store.removeAccountData(accountId);
  mailboxSession(accountId);
  mocks.broadcast.mockClear();
}

it("doesn't refresh Sent in a replacement mailbox after a delayed scheduled send", async () => {
  const started = gate(),
    release = gate();
  mocks.send.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return { messageId: "sent" };
  });
  await schedule.scheduleSend("me", mail, Date.now() + 1);
  vi.setSystemTime(Date.now() + 2);
  const tick = schedule.processSchedules();
  await started.promise;
  await reconnect("me");
  release.resolve();
  await tick;
  expect(mocks.getSummaries).not.toHaveBeenCalled();
  expect(mocks.broadcast).not.toHaveBeenCalled();
});

it("doesn't recreate an old draft when a cancellation outlives its mailbox", async () => {
  const started = gate(),
    release = gate();
  held.cancelScheduledSend.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return "cancelled";
  });
  await schedule.scheduleSend("outlook", mail, Date.now() + 1);
  const result = schedule.cancelSchedule(schedule.listSchedules()[0].id);
  await started.promise;
  await reconnect("outlook");
  release.resolve();
  await expect(result).rejects.toThrow();
  expect(mocks.saveDraft).not.toHaveBeenCalled();
  expect(mocks.broadcast).not.toHaveBeenCalled();
});

it("drops a stale snooze wakeup when the account reconnects", async () => {
  const started = gate(),
    release = gate();
  store.upsertMessages("me", [row("old", ["INBOX"])]);
  await schedule.snoozeThread("me", "thread", Date.now() + 1);
  mocks.getSummaries.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return [row("old", [])];
  });
  vi.setSystemTime(Date.now() + 2);
  const tick = schedule.processSchedules();
  await started.promise;
  await reconnect("me");
  release.resolve();
  await tick;
  expect(mocks.modifyMessage).not.toHaveBeenCalled();
  expect(mocks.broadcast).not.toHaveBeenCalled();
  expect(store.getThreadMessages("me", "thread")).toEqual([]);
});

it("never drops new schedules if an earlier mailbox lookup resolves as missing", async () => {
  const started = gate(),
    release = gate();
  mocks.getAccount.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return null;
  });
  await schedule.scheduleSend("me", mail, Date.now() + 1);
  vi.setSystemTime(Date.now() + 2);
  const tick = schedule.processSchedules();
  await started.promise;
  await reconnect("me");
  await schedule.scheduleSend("me", mail, Date.now() + 60000);
  release.resolve();
  await tick;
  expect(schedule.listSchedules()).toHaveLength(1);
});
