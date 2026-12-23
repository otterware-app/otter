import { testClock, answering, gate } from "@otter/runtime/testing";
import * as Effect from "effect/Effect";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { Platform, SqlDatabase } from "@otter/runtime/platform";
import type { ImapSettings } from "@otter/contracts/mail";
import type { MessageSummary } from "@otter/contracts/mail-model";

import { mailProvider } from "./mail-provider.ts";

const mocks = vi.hoisted(() => ({
  capabilities: { archiveFolder: false },
  send: vi.fn(),
  saveDraft: vi.fn(),
  getDraftVersion: vi.fn(),
  getSummaries: vi.fn(),
  modifyThread: vi.fn(),
  modifyMessage: vi.fn(),
  getAccount: vi.fn(),
  imapSettingsOf: vi.fn(),
  assertMailboxActive: vi.fn(),
  broadcast: vi.fn(),
}));
const held = vi.hoisted(() => ({ scheduleSend: vi.fn(), cancelScheduledSend: vi.fn() }));
vi.mock("@otter/extension-mail/core/providers/index", () => ({
  providerFor: (accountId: string) =>
    mailProvider(accountId === "outlook" ? { ...mocks, ...held } : mocks),
  capabilitiesOf: () => mocks.capabilities,
}));
vi.mock("@otter/runtime/connections/account-store", () => ({
  grantsService: () => true,
  getAccount: answering(mocks.getAccount),
  imapSettingsOf: mocks.imapSettingsOf,
  assertMailboxActive: mocks.assertMailboxActive,
}));
vi.mock("@otter/extension-mail/core/sync/notifier", () => ({
  updateDockBadge: () => Effect.sync(() => {}),
}));
let database: DatabaseSync;
let schedule: typeof import("@otter/extension-mail/core/sync/mail-schedule");
let store: typeof import("@otter/extension-mail/core/storage/mail-store");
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

async function loadScheduler() {
  vi.resetModules();
  const { setTestHost } = await import("@otter/runtime/test-host");
  setTestHost({
    database: () => database as unknown as SqlDatabase,
    broadcast: mocks.broadcast,
    onResume: () => () => {},
    log: () => {},
  } as unknown as Platform);
  schedule = await import("@otter/extension-mail/core/sync/mail-schedule");
  store = await import("@otter/extension-mail/core/storage/mail-store");
}

const now = () => timer.clock.currentTimeMillisUnsafe();
let timer: Awaited<ReturnType<typeof testClock>>;
beforeEach(async () => {
  timer = await testClock();
  vi.resetAllMocks();
  await timer.adjust(Date.parse("2026-10-02T12:00:00Z"));
  database = new DatabaseSync(":memory:");
  await loadScheduler();
  mocks.capabilities.archiveFolder = false;
  mocks.getAccount.mockResolvedValue({ id: "me" });
  mocks.send.mockResolvedValue({});
  mocks.getSummaries.mockResolvedValue([]);
  mocks.saveDraft.mockResolvedValue({ draftId: "draft" });
  held.scheduleSend.mockResolvedValue({ messageId: "held" });
  held.cancelScheduledSend.mockResolvedValue("cancelled");
});
afterEach(async () => {
  await timer.close();
  database.close();
});

describe("persistent mail scheduling", () => {
  it("sends only when due, with replies and attachments intact, even with concurrent ticks", async () => {
    await timer.run(schedule.scheduleSend("me", mail, now() + 60_000));
    await timer.run(schedule.processDue);
    expect(mocks.send).not.toHaveBeenCalled();
    await timer.adjust(60_000);
    await Promise.all([timer.run(schedule.processDue), timer.run(schedule.processDue)]);
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith("me", mail);
    expect(await timer.run(schedule.listSchedules())).toEqual([]);
  });
  it("leaves unfamiliar schedule rows alone and keeps extra fields on scheduled mail", async () => {
    const future = {
      ...mail,
      extra: "kept",
      attachments: mail.attachments.map((file) => ({ ...file, extra: true })),
    };
    await timer.run(schedule.scheduleSend("me", future, now() + 60_000));
    database
      .prepare(
        "INSERT INTO mail_schedule (id,accountId,kind,dueAt,state,subject) VALUES ('other','me','future',?,'pending','Future')",
      )
      .run(now());
    await timer.adjust(60_000);
    await timer.run(schedule.processDue);
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith("me", future);
    expect(database.prepare("SELECT id FROM mail_schedule").all()).toEqual([{ id: "other" }]);
  });
  it("loads overdue work from the durable queue after restarting the service", async () => {
    await timer.run(schedule.scheduleSend("me", mail, now() + 60_000));
    await loadScheduler();
    await timer.adjust(120_000);
    await timer.run(schedule.processDue);
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith("me", mail);
    expect(await timer.run(schedule.listSchedules())).toEqual([]);
  });
  it("rejects invalid and past times", async () => {
    for (const time of [NaN, Infinity, now(), now() - 1])
      await expect(timer.run(schedule.scheduleSend("me", mail, time))).rejects.toThrow("future");
    expect(await timer.run(schedule.listSchedules())).toEqual([]);
  });
  it("does not retry an uncertain delivery", async () => {
    mocks.send.mockRejectedValue(new Error("Connection lost"));
    await timer.run(schedule.scheduleSend("me", mail, now() + 1));
    await timer.adjust(2);
    await timer.run(schedule.processDue);
    await timer.run(schedule.processDue);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect((await timer.run(schedule.listSchedules()))[0]).toMatchObject({
      state: "failed",
      error: "Connection lost",
    });
  });
  it("cancels into Drafts without sending, even if mirroring fails", async () => {
    mocks.saveDraft.mockResolvedValue({ draftId: "draft", messageId: "new-draft" });
    mocks.getSummaries.mockRejectedValue(new Error("Offline"));
    await timer.run(schedule.scheduleSend("me", mail, now() + 1));
    await timer.run(schedule.cancelSchedule((await timer.run(schedule.listSchedules()))[0].id));
    await timer.adjust(2);
    await timer.run(schedule.processDue);
    expect(mocks.saveDraft).toHaveBeenCalledExactlyOnceWith("me", mail);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(await timer.run(schedule.listSchedules())).toEqual([]);
  });
  it("retains the payload when restoring to Drafts fails", async () => {
    mocks.saveDraft.mockRejectedValue(new Error("Offline"));
    await timer.run(schedule.scheduleSend("me", mail, now() + 1));
    await expect(
      timer.run(schedule.cancelSchedule((await timer.run(schedule.listSchedules()))[0].id)),
    ).rejects.toThrow("Offline");
    expect((await timer.run(schedule.listSchedules()))[0].state).toBe("failed");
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
    await timer.run(schedule.scheduleSend("me", mail, now() + 1));
    await timer.adjust(2);
    const tick = timer.run(schedule.processDue);
    await expect(
      timer.run(schedule.cancelSchedule((await timer.run(schedule.listSchedules()))[0].id)),
    ).rejects.toThrow("Offline");
    release({ id: "me" });
    await tick;
    expect(mocks.send).not.toHaveBeenCalled();
    expect((await timer.run(schedule.listSchedules()))[0].state).toBe("failed");
  });
  it("never sends queued mail for a removed account", async () => {
    mocks.getAccount.mockResolvedValue(null);
    await timer.run(schedule.scheduleSend("me", mail, now() + 1));
    await timer.adjust(2);
    await timer.run(schedule.processDue);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(await timer.run(schedule.listSchedules())).toEqual([]);
  });
  it("recovers interrupted claims without resending them on restart", async () => {
    await timer.run(schedule.scheduleSend("me", mail, now() + 1));
    database.prepare("UPDATE mail_schedule SET state = 'running'").run();
    await timer.adjust(2);
    await timer.run(schedule.recoverSchedules());
    await timer.run(schedule.processDue);
    expect((await timer.run(schedule.listSchedules()))[0]).toMatchObject({
      state: "failed",
    });
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it("archives snoozed conversations and restores received mail, leaving Sent and Trash alone", async () => {
    await timer.run(
      store.upsertMessages("me", [row("received", ["INBOX"]), row("reply", ["SENT"])]),
    );
    await timer.run(schedule.snoozeThread("me", "thread", now() + 1));
    expect(await timer.run(store.getMessageLabelIds("me", "received"))).not.toContain("INBOX");
    expect(mocks.modifyThread).toHaveBeenCalledWith("me", "thread", { removeLabelIds: ["INBOX"] });
    mocks.getSummaries.mockResolvedValue([
      row("received", []),
      row("reply", ["SENT"]),
      row("trashed", ["TRASH"]),
    ]);
    await timer.adjust(2);
    await timer.run(schedule.processDue);
    expect(mocks.modifyMessage).toHaveBeenCalledExactlyOnceWith("me", "received", {
      addLabelIds: ["INBOX"],
    });
    expect(await timer.run(store.getMessageLabelIds("me", "received"))).toContain("INBOX");
    expect(await timer.run(schedule.listSchedules())).toEqual([]);
  });
  it("snoozes into the Archive where it's a folder (Outlook, IMAP), and wakes back out of it", async () => {
    mocks.capabilities.archiveFolder = true;
    await timer.run(
      store.upsertMessages("me", [row("received", ["INBOX"]), row("reply", ["SENT"])]),
    );
    await timer.run(schedule.snoozeThread("me", "thread", now() + 1));
    expect(await timer.run(store.getMessageLabelIds("me", "received"))).toEqual(["ARCHIVE"]);
    expect(await timer.run(store.getMessageLabelIds("me", "reply"))).toEqual(["SENT"]);
    mocks.getSummaries.mockResolvedValue([row("received", ["ARCHIVE"]), row("reply", ["SENT"])]);
    await timer.adjust(2);
    await timer.run(schedule.processDue);
    expect(mocks.modifyMessage).toHaveBeenCalledExactlyOnceWith("me", "received", {
      addLabelIds: ["INBOX"],
    });
    expect(await timer.run(store.getMessageLabelIds("me", "received"))).toEqual(["INBOX"]);
  });
  it("returns a snoozed email sent to yourself to the inbox", async () => {
    await timer.run(store.upsertMessages("me", [row("self", ["SENT", "INBOX"])]));
    await timer.run(schedule.snoozeThread("me", "thread", now() + 60_000));
    mocks.getSummaries.mockResolvedValue([row("self", ["SENT"])]);
    await timer.run(schedule.cancelSchedule((await timer.run(schedule.listSchedules()))[0].id));
    expect(mocks.modifyMessage).toHaveBeenCalledExactlyOnceWith("me", "self", {
      addLabelIds: ["INBOX"],
    });
  });
  it("prevents overlapping snoozes and supports waking early", async () => {
    await timer.run(store.upsertMessages("me", [row("received", ["INBOX"])]));
    await timer.run(schedule.snoozeThread("me", "thread", now() + 60_000));
    await expect(timer.run(schedule.snoozeThread("me", "thread", now() + 90_000))).rejects.toThrow(
      "already snoozed",
    );
    mocks.getSummaries.mockResolvedValue([row("received", [])]);
    await timer.run(schedule.cancelSchedule((await timer.run(schedule.listSchedules()))[0].id));
    expect(mocks.modifyMessage).toHaveBeenCalledTimes(1);
    expect(await timer.run(schedule.listSchedules())).toEqual([]);
  });
  it("keeps a failed archive recoverable", async () => {
    await timer.run(store.upsertMessages("me", [row("received", ["INBOX"])]));
    mocks.modifyThread.mockRejectedValue(new Error("Offline"));
    await expect(timer.run(schedule.snoozeThread("me", "thread", now() + 60_000))).rejects.toThrow(
      "Offline",
    );
    expect((await timer.run(schedule.listSchedules()))[0].state).toBe("failed");
    expect(await timer.run(store.getMessageLabelIds("me", "received"))).toContain("INBOX");
  });

  it("hands sends to a server that holds them, and never sends them here", async () => {
    await timer.run(schedule.scheduleSend("outlook", mail, now() + 60_000));
    expect(held.scheduleSend).toHaveBeenCalledExactlyOnceWith(
      "outlook",
      mail,
      now() + 60_000,
      undefined,
    );
    expect((await timer.run(schedule.listSchedules()))[0]).toMatchObject({
      state: "pending",
      onServer: true,
    });
    await timer.adjust(60_000);
    await timer.run(schedule.processDue);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(await timer.run(schedule.listSchedules())).toEqual([]);
  });
  it("queues nothing when the server refuses the send", async () => {
    held.scheduleSend.mockRejectedValue(new Error("Offline"));
    await expect(timer.run(schedule.scheduleSend("outlook", mail, now() + 60_000))).rejects.toThrow(
      "Offline",
    );
    expect(await timer.run(schedule.listSchedules())).toEqual([]);
  });
  it("cancels a held send on the server, then restores it to Drafts", async () => {
    await timer.run(schedule.scheduleSend("outlook", mail, now() + 60_000));
    expect(
      await timer.run(schedule.cancelSchedule((await timer.run(schedule.listSchedules()))[0].id)),
    ).toBe("cancelled");
    expect(held.cancelScheduledSend).toHaveBeenCalledExactlyOnceWith("outlook", "held");
    expect(mocks.saveDraft).toHaveBeenCalledExactlyOnceWith("outlook", mail);
    expect(await timer.run(schedule.listSchedules())).toEqual([]);
  });
  it("says when the server already sent it, restoring nothing", async () => {
    held.cancelScheduledSend.mockResolvedValue("sent");
    await timer.run(schedule.scheduleSend("outlook", mail, now() + 60_000));
    expect(
      await timer.run(schedule.cancelSchedule((await timer.run(schedule.listSchedules()))[0].id)),
    ).toBe("sent");
    expect(mocks.saveDraft).not.toHaveBeenCalled();
    expect(await timer.run(schedule.listSchedules())).toEqual([]);
  });
  it("only restores the draft when retrying a cancel the server already took", async () => {
    mocks.saveDraft.mockRejectedValueOnce(new Error("Offline"));
    await timer.run(schedule.scheduleSend("outlook", mail, now() + 60_000));
    await expect(
      timer.run(schedule.cancelSchedule((await timer.run(schedule.listSchedules()))[0].id)),
    ).rejects.toThrow("Offline");
    expect((await timer.run(schedule.listSchedules()))[0]).toMatchObject({
      state: "failed",
      onServer: false,
    });
    await timer.run(schedule.cancelSchedule((await timer.run(schedule.listSchedules()))[0].id));
    expect(held.cancelScheduledSend).toHaveBeenCalledTimes(1);
    expect(mocks.saveDraft).toHaveBeenCalledTimes(2);
    expect(await timer.run(schedule.listSchedules())).toEqual([]);
  });
  it("keeps a send that may have gone for review, and restores it beside its draft, never twice", async () => {
    await timer.run(schedule.holdForReview("me", mail, "draft"));
    expect(await timer.run(schedule.listSchedules())).toMatchObject([
      {
        kind: "send",
        state: "failed",
        error: "May have been sent. Check Sent before sending again.",
      },
    ]);
    await timer.adjust(60_000);
    await timer.run(schedule.processDue);
    expect(mocks.send).not.toHaveBeenCalled();

    mocks.getDraftVersion.mockResolvedValue("draft-message");
    expect(
      await timer.run(schedule.cancelSchedule((await timer.run(schedule.listSchedules()))[0].id)),
    ).toBe("cancelled");
    expect(mocks.getDraftVersion).toHaveBeenCalledWith("me", "draft");
    expect(mocks.saveDraft).not.toHaveBeenCalled();

    await timer.run(schedule.holdForReview("me", mail, "draft"));
    mocks.getDraftVersion.mockResolvedValue(null);
    await timer.run(schedule.cancelSchedule((await timer.run(schedule.listSchedules()))[0].id));
    expect(mocks.saveDraft).toHaveBeenCalledExactlyOnceWith("me", mail);
    expect(await timer.run(schedule.listSchedules())).toEqual([]);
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
      .run(now() + 1, JSON.stringify(mail));
    expect((await timer.run(schedule.listSchedules()))[0]).toMatchObject({
      id: "old",
      onServer: false,
    });
    await timer.adjust(2);
    await timer.run(schedule.processDue);
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith("me", mail);
  });
});

async function reconnect(accountId: string) {
  const { closeMailbox, mailboxSession } = await import("@otter/runtime/connections/session");
  await timer.run(schedule.removeAccountSchedules(accountId));
  await timer.run(closeMailbox(accountId));
  await timer.run(store.removeAccountData(accountId));
  mailboxSession(accountId);
  mocks.broadcast.mockClear();
}

describe("replacing an IMAP mailbox at the same address", () => {
  const first: ImapSettings = {
    username: "Alice",
    imap: { host: "imap.example.org", port: 993, security: "tls" },
    smtp: { host: "smtp.example.org", port: 465, security: "tls" },
  };
  const second = { ...first, username: "alice" };
  const third = { ...second, smtp: { ...second.smtp, host: "new.example.org" } };
  const originals = () =>
    database
      .prepare(
        "SELECT id, subject, threadId, payload FROM mail_schedule WHERE accountId = 'me' ORDER BY id",
      )
      .all();

  async function replace(previous = first, next = second) {
    const { closeMailbox, mailboxSession } = await import("@otter/runtime/connections/session");
    const closing = timer.run(closeMailbox("me"));
    await timer.run(schedule.markMailboxSchedulesForReview("me", previous));
    await timer.run(store.removeAccountData("me", { keepDeliveries: true }));
    mocks.imapSettingsOf.mockReturnValue(next);
    mailboxSession("me");
    await closing;
  }

  it("preserves the positional schedule inserts used by installed clients", async () => {
    await timer.run(schedule.scheduleSend("me", mail, now() + 1));
    await replace();
    database
      .prepare(
        "INSERT INTO mail_schedule VALUES ('other', 'me', 'send', ?, 'pending', 'Current', NULL, ?, NULL, NULL)",
      )
      .run(now() + 1, JSON.stringify({ ...mail, subject: "Current" }));
    await timer.adjust(2);
    await timer.run(schedule.processDue);
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith("me", { ...mail, subject: "Current" });
    expect(await timer.run(schedule.listSchedules())).toMatchObject([{ state: "failed" }]);
  });

  it("rolls back the review marker if SQLite cannot pause a schedule", async () => {
    await timer.run(schedule.scheduleSend("me", mail, now() + 1));
    database.exec(
      "CREATE TRIGGER refuse BEFORE UPDATE ON mail_schedule BEGIN SELECT RAISE(ABORT,'disk full'); END;",
    );
    await expect(timer.run(schedule.markMailboxSchedulesForReview("me", first))).rejects.toThrow(
      "disk full",
    );
    expect(await timer.run(schedule.listSchedules())).toMatchObject([
      { state: "pending", subject: mail.subject },
    ]);
  });

  it("preserves payloads and receipts but blocks automatic and manual recovery into the replacement", async () => {
    await timer.run(store.upsertMessages("me", [row("received", ["INBOX"])]));
    await timer.run(store.setKv("deliveryReceipts:me", "prior receipts"));
    await timer.run(schedule.scheduleSend("me", mail, now() + 1));
    await timer.run(schedule.snoozeThread("me", "thread", now() + 1));
    await timer.run(schedule.holdForReview("me", mail, "private-draft"));
    await timer.run(schedule.scheduleSend("other", mail, now() + 1));
    const before = originals();
    mocks.broadcast.mockClear();
    await replace();
    expect(mocks.broadcast).toHaveBeenCalledWith("gmail:schedule-changed", undefined);
    expect(mocks.broadcast).toHaveBeenCalledWith("gmail:schedule-failed", undefined);
    await timer.adjust(2);
    await loadScheduler();
    await timer.run(schedule.recoverSchedules());
    await timer.run(schedule.processDue);
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith("other", mail);
    expect(await timer.run(schedule.listSchedules())).toHaveLength(3);
    for (const entry of await timer.run(schedule.listSchedules())) {
      expect(entry).toMatchObject({
        state: "failed",
        error: expect.stringMatching(/reconnect the original mailbox/i),
        threadId: null,
      });
      expect(entry.subject).not.toBe(mail.subject);
      expect(entry).not.toHaveProperty("originalMailbox");
      await expect(timer.run(schedule.cancelSchedule(entry.id))).rejects.toThrow(
        /reconnect the original mailbox/i,
      );
    }
    expect(mocks.saveDraft).not.toHaveBeenCalled();
    expect(mocks.getDraftVersion).not.toHaveBeenCalled();
    expect(mocks.getSummaries).not.toHaveBeenCalled();
    expect(originals()).toEqual(before);
    expect(await timer.run(store.getKv("deliveryReceipts:me"))).toBe("prior receipts");
    await timer.run(store.upsertMessages("me", [row("received", ["INBOX"])]));
    await timer.run(schedule.snoozeThread("me", "thread", now() + 10_000));
    expect(
      (await timer.run(schedule.listSchedules())).filter((entry) => entry.state === "pending"),
    ).toHaveLength(1);
  });

  it("remembers each original mailbox across switches and permits manual recovery only there", async () => {
    await timer.run(schedule.scheduleSend("me", mail, now() + 1));
    const original = (await timer.run(schedule.listSchedules()))[0].id;
    await replace();
    await timer.run(schedule.scheduleSend("me", { ...mail, subject: "Second" }, now() + 2));
    const newer = (await timer.run(schedule.listSchedules()))[1].id;
    await replace(second, third);
    await expect(timer.run(schedule.cancelSchedule(newer))).rejects.toThrow(/original mailbox/i);
    await replace(third, { ...first, imap: { ...first.imap, host: "IMAP.EXAMPLE.ORG" } });
    await timer.adjust(3);
    await timer.run(schedule.processDue);
    expect(mocks.send).not.toHaveBeenCalled();
    expect((await timer.run(schedule.listSchedules()))[0]).toMatchObject({
      state: "failed",
      subject: mail.subject,
    });
    expect(await timer.run(schedule.cancelSchedule(original))).toBe("cancelled");
    expect(mocks.saveDraft).toHaveBeenCalledExactlyOnceWith("me", mail);
    await expect(timer.run(schedule.cancelSchedule(newer))).rejects.toThrow(/original mailbox/i);
    expect(database.prepare("SELECT id FROM mail_schedule_origins").all()).toEqual([{ id: newer }]);
    await timer.run(schedule.removeAccountSchedules("me"));
    expect(database.prepare("SELECT id FROM mail_schedule_origins").all()).toEqual([]);
  });

  it("keeps an in-flight SMTP send for review without filing or replaying it on the new server", async () => {
    const started = gate(),
      release = gate();
    mocks.send.mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      return { messageId: "sent" };
    });
    await timer.run(schedule.scheduleSend("me", mail, now() + 1));
    const before = originals();
    await timer.adjust(2);
    const tick = timer.run(schedule.processDue);
    await started.promise;
    await replace();
    release.resolve();
    await tick;
    await timer.run(schedule.processDue);
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.getSummaries).not.toHaveBeenCalled();
    expect(originals()).toEqual(before);
    expect((await timer.run(schedule.listSchedules()))[0].state).toBe("failed");
  });

  it("does not restore a draft after an old mailbox lookup resolves", async () => {
    const started = gate(),
      release = gate();
    await timer.run(schedule.holdForReview("me", mail, "old-draft"));
    mocks.getDraftVersion.mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
      return null;
    });
    const result = timer.run(
      schedule.cancelSchedule((await timer.run(schedule.listSchedules()))[0].id),
    );
    await started.promise;
    await replace();
    release.resolve();
    await expect(result).rejects.toThrow();
    expect(mocks.saveDraft).not.toHaveBeenCalled();
    expect((await timer.run(schedule.listSchedules()))[0].state).toBe("failed");
  });

  it("keeps a late snooze from archiving a collision on the new server", async () => {
    const started = gate(),
      release = gate();
    mocks.modifyThread.mockImplementationOnce(async () => {
      started.resolve();
      await release.promise;
    });
    await timer.run(store.upsertMessages("me", [row("same-id", ["INBOX"])]));
    const pending = timer.run(schedule.snoozeThread("me", "thread", now() + 1));
    await started.promise;
    const before = originals();
    await replace();
    await timer.run(store.upsertMessages("me", [row("same-id", ["INBOX"])]));
    release.resolve();
    await expect(pending).rejects.toThrow();
    await timer.adjust(2);
    await timer.run(schedule.processDue);
    expect(await timer.run(store.getMessageLabelIds("me", "same-id"))).toEqual(["INBOX"]);
    expect(mocks.getSummaries).not.toHaveBeenCalled();
    expect(mocks.modifyMessage).not.toHaveBeenCalled();
    expect(originals()).toEqual(before);
    expect((await timer.run(schedule.listSchedules()))[0].state).toBe("failed");
  });

  it("blocks new scheduling and manual recovery while credentials are changing", async () => {
    const time = now() + 30_000;
    await timer.run(schedule.scheduleSend("me", mail, time));
    await timer.run(schedule.markMailboxSchedulesForReview("me", first));
    mocks.imapSettingsOf.mockReturnValue(first);
    mocks.assertMailboxActive.mockImplementation(() => {
      throw new Error("Reconfiguring");
    });
    await expect(
      timer.run(schedule.cancelSchedule((await timer.run(schedule.listSchedules()))[0].id)),
    ).rejects.toThrow("Reconfiguring");
    await expect(timer.run(schedule.scheduleSend("me", mail, time))).rejects.toThrow(
      "Reconfiguring",
    );
    await expect(timer.run(schedule.snoozeThread("me", "thread", time))).rejects.toThrow(
      "Reconfiguring",
    );
    expect(mocks.saveDraft).not.toHaveBeenCalled();
    expect(await timer.run(schedule.listSchedules())).toMatchObject([{ state: "failed" }]);
  });

  it("cannot cross a mailbox change during the claim notification", async () => {
    const { closeMailbox } = await import("@otter/runtime/connections/session");
    await timer.run(schedule.scheduleSend("me", mail, now() + 1));
    mocks.broadcast.mockImplementationOnce(async () => {
      void timer.run(closeMailbox("me"));
      await timer.run(schedule.markMailboxSchedulesForReview("me", first));
      mocks.imapSettingsOf.mockReturnValue(second);
    });
    await timer.adjust(2);
    await timer.run(schedule.processDue);
    expect(mocks.send).not.toHaveBeenCalled();
    expect((await timer.run(schedule.listSchedules()))[0].state).toBe("failed");
  });
});

it("doesn't refresh Sent in a replacement mailbox after a delayed scheduled send", async () => {
  const started = gate(),
    release = gate();
  mocks.send.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return { messageId: "sent" };
  });
  await timer.run(schedule.scheduleSend("me", mail, now() + 1));
  await timer.adjust(2);
  const tick = timer.run(schedule.processDue);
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
  await timer.run(schedule.scheduleSend("outlook", mail, now() + 1));
  const result = timer.run(
    schedule.cancelSchedule((await timer.run(schedule.listSchedules()))[0].id),
  );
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
  await timer.run(store.upsertMessages("me", [row("old", ["INBOX"])]));
  await timer.run(schedule.snoozeThread("me", "thread", now() + 1));
  mocks.getSummaries.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return [row("old", [])];
  });
  await timer.adjust(2);
  const tick = timer.run(schedule.processDue);
  await started.promise;
  await reconnect("me");
  release.resolve();
  await tick;
  expect(mocks.modifyMessage).not.toHaveBeenCalled();
  expect(mocks.broadcast).not.toHaveBeenCalled();
  expect(await timer.run(store.getThreadMessages("me", "thread"))).toEqual([]);
});

it("never drops new schedules if an earlier mailbox lookup resolves as missing", async () => {
  const started = gate(),
    release = gate();
  mocks.getAccount.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return null;
  });
  await timer.run(schedule.scheduleSend("me", mail, now() + 1));
  await timer.adjust(2);
  const tick = timer.run(schedule.processDue);
  await started.promise;
  await reconnect("me");
  await timer.run(schedule.scheduleSend("me", mail, now() + 60000));
  release.resolve();
  await tick;
  expect(await timer.run(schedule.listSchedules())).toHaveLength(1);
});
