import { ProviderRateLimited } from "@otter/contracts/failures";
import { getKv, setKv } from "@otter/runtime/connections/state";
import { DatabaseSync } from "node:sqlite";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { closeMailbox, closeMailboxes } from "@otter/runtime/connections/session";
import { drafts } from "@otter/extension-mail/core/operations/drafts";
import { delivery } from "@otter/extension-mail/core/operations/send";
import {
  draftSession,
  draftFingerprint,
} from "@otter/extension-mail/core/operations/draft-sessions";
import { SendUncertain, type MailProvider } from "@otter/extension-mail/core/providers/provider";
import { getDb } from "@otter/extension-mail/core/storage/database";
import { removeAccountData } from "@otter/extension-mail/core/storage/mail-store";
import { cancelSchedule, listSchedules } from "@otter/extension-mail/core/sync/mail-schedule";
import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/test-host";
import { drainWrites } from "@otter/runtime/writes";
import { gate, type Promised } from "@otter/runtime/testing";
import { mailProvider } from "./mail-provider.ts";

const provider = {
  send: vi.fn<Promised<MailProvider["send"]>>(),
  sendDraft: vi.fn<Promised<MailProvider["sendDraft"]>>(),
  getDraftVersion: vi.fn<Promised<MailProvider["getDraftVersion"]>>(),
  saveDraft: vi.fn<Promised<MailProvider["saveDraft"]>>(),
  getSummaries: vi.fn<Promised<MailProvider["getSummaries"]>>(),
  scheduleSend: undefined as Promised<NonNullable<MailProvider["scheduleSend"]>> | undefined,
  cancelScheduledSend: vi.fn<Promised<NonNullable<MailProvider["cancelScheduledSend"]>>>(),
};
vi.mock("@otter/extension-mail/core/providers/index", () => ({
  providerFor: () => mailProvider(provider),
}));
vi.mock("@otter/runtime/connections/account-store", () => ({
  grantsService: () => true,
  getAccount: () => Effect.succeed({ id: "me" }),
  assertMailboxActive: () => {},
}));
vi.mock("@otter/extension-mail/core/sync/notifier", () => ({
  updateDockBadge: () => Effect.sync(() => {}),
}));

const params = {
  accountId: "me",
  sessionKey: "composer",
  to: "team@example.test",
  subject: "Private subject",
  body: "Confidential text",
  attachments: [{ name: "private.txt", mimeType: "text/plain", base64: "c2VjcmV0", size: 6 }],
};
const sent = { status: "sent", messageId: "sent-id" };
let database: DatabaseSync;
function host() {
  setTestHost({
    database: () => database,
    log: vi.fn(),
    broadcast: vi.fn(),
  } as unknown as Platform);
}

beforeEach(async () => {
  database = new DatabaseSync(":memory:");
  host();
  await Effect.runPromise(getDb);
  provider.scheduleSend = undefined;
  provider.cancelScheduledSend.mockReset().mockResolvedValue("cancelled");
  provider.send.mockReset().mockResolvedValue({ messageId: sent.messageId });
  provider.sendDraft.mockReset().mockResolvedValue({ messageId: sent.messageId });
  provider.getDraftVersion.mockReset().mockResolvedValue("draft-message");
  provider.saveDraft.mockReset().mockResolvedValue({ draftId: "draft" });
  provider.getSummaries.mockReset().mockResolvedValue([]);
});

afterEach(async () => {
  await Effect.runPromise(drainWrites);
  await Effect.runPromise(closeMailboxes);
  database.close();
});

const send = (changes: Partial<Parameters<typeof delivery.sendMessage>[0]> = {}) =>
  Effect.runPromise(delivery.sendMessage({ ...params, ...changes }));

it("delivers a replayed composer once, even if its first caller left while sending", async () => {
  const started = gate(),
    release = gate();
  provider.send.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return { messageId: sent.messageId };
  });
  const caller = new AbortController();
  const first = Effect.runPromiseExit(delivery.sendMessage(params), { signal: caller.signal });
  await started.promise;
  caller.abort();
  expect(Exit.isFailure(await first)).toBe(true);
  const retry = send();
  release.resolve();
  expect(await retry).toEqual(sent);
  await Effect.runPromise(drainWrites);
  host();
  expect(await send()).toEqual(sent);
  expect(provider.send).toHaveBeenCalledOnce();
  const receipts = JSON.stringify(database.prepare("SELECT value FROM kv").all());
  expect(receipts).not.toMatch(/team@example|Confidential|Private|private\.txt|c2VjcmV0/);
});

it("leaves an interrupted claim uncertain after a restart", async () => {
  const started = gate(),
    release = gate();
  provider.send.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return { messageId: sent.messageId };
  });
  const first = send();
  await started.promise;
  const snapshot = database.prepare("SELECT key, value FROM kv").all();
  release.resolve();
  await first;
  database.exec("DELETE FROM kv");
  for (const row of snapshot)
    database.prepare("INSERT INTO kv(key, value) VALUES (?,?)").run(row.key, row.value);
  host();
  expect(await send()).toEqual({ status: "uncertain" });
  expect(provider.send).toHaveBeenCalledOnce();
});

it("keeps a second window from resending an already used draft", async () => {
  draftSession("me").remember(
    "draft",
    await Effect.runPromise(draftFingerprint(params)),
    "draft-message",
  );
  const results = await Promise.all([
    send({ draftId: "draft" }),
    send({ draftId: "draft", sessionKey: "window2" }),
  ]);
  expect(results).toEqual([sent, sent]);
  expect(provider.sendDraft).toHaveBeenCalledOnce();
  expect(provider.send).not.toHaveBeenCalled();
  expect(provider.saveDraft).not.toHaveBeenCalled();
});

it("allows retry after a confirmed refusal and keeps distinct messages independent", async () => {
  provider.send.mockRejectedValueOnce(new Error("Refused"));
  await expect(send()).rejects.toThrow("Refused");
  expect(await send()).toEqual(sent);
  await send({ sessionKey: "another" });
  await send({ accountId: "other" });
  await send({ sessionKey: undefined });
  await send({ sessionKey: undefined });
  await Effect.runPromise(removeAccountData("me"));
  await send();
  expect(provider.send).toHaveBeenCalledTimes(6);
  expect(provider.sendDraft).toHaveBeenCalledOnce();
});

it("doesn't silently confirm changed content as the previous delivery", async () => {
  expect(await send()).toEqual(sent);
  await expect(send({ body: "An edit" })).rejects.toThrow(/check sent/i);
  await expect(send({ attachments: [] })).rejects.toThrow(/check sent/i);
  expect(provider.send).toHaveBeenCalledOnce();
});

it("holds an ambiguous result once until the user restores the draft for another send", async () => {
  draftSession("me").remember(
    "draft",
    await Effect.runPromise(draftFingerprint(params)),
    "draft-message",
  );
  provider.sendDraft.mockRejectedValueOnce(new SendUncertain({ draftId: "draft" }));
  const draft = { draftId: "draft" };
  expect(await send(draft)).toEqual({ status: "uncertain" });
  expect(await send(draft)).toEqual({ status: "uncertain" });
  expect(await Effect.runPromise(listSchedules())).toHaveLength(1);
  expect(provider.sendDraft).toHaveBeenCalledOnce();
  await Effect.runPromise(cancelSchedule((await Effect.runPromise(listSchedules()))[0].id));
  expect(await send({ ...draft, sessionKey: "restored" })).toEqual(sent);
  expect(provider.sendDraft).toHaveBeenCalledTimes(2);
});

it("doesn't enqueue a scheduled send twice, including after a restart", async () => {
  const scheduledAt = Date.now() + 60_000;
  const schedule = () => Effect.runPromise(delivery.scheduleMessage({ ...params, scheduledAt }));
  expect(await schedule()).toEqual({ status: "scheduled" });
  host();
  expect(await schedule()).toEqual({ status: "scheduled" });
  expect(await Effect.runPromise(listSchedules())).toHaveLength(1);
  expect(provider.send).not.toHaveBeenCalled();
});

it("drops a late save before it can populate a reconnected mailbox", async () => {
  const started = gate(),
    release = gate();
  provider.saveDraft.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return { draftId: "old", messageId: "old" };
  });
  const result = Effect.runPromiseExit(drafts.saveDraft(params));
  await started.promise;
  await Effect.runPromise(closeMailbox(params.accountId));
  await Effect.runPromise(removeAccountData(params.accountId));
  release.resolve();
  expect(Exit.isFailure(await result)).toBe(true);
  expect(draftSession(params.accountId, params.sessionKey).draftId).toBeUndefined();
  expect(database.prepare("SELECT id FROM messages").all()).toEqual([]);
});

it("never restores a stale review, receipt or draft when delivery outlives removal", async () => {
  const started = gate(),
    release = gate();
  provider.send.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    throw new SendUncertain();
  });
  const old = send();
  await started.promise;
  await Effect.runPromise(closeMailbox(params.accountId));
  await Effect.runPromise(removeAccountData(params.accountId));
  const next = await send();
  release.resolve();
  expect(await old).toEqual({ status: "uncertain" });
  expect(await Effect.runPromise(listSchedules())).toEqual([]);
  expect(next).toEqual(sent);
  expect(await send()).toEqual(sent);
  expect(provider.send).toHaveBeenCalledTimes(2);
  expect(provider.saveDraft).not.toHaveBeenCalled();
});

it("prevents a queued autosave from reviving a sent draft", async () => {
  const started = gate(),
    release = gate();
  const draftId = "saved";
  draftSession("me", params.sessionKey).remember(
    draftId,
    await Effect.runPromise(draftFingerprint(params)),
  );
  provider.sendDraft.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return { messageId: sent.messageId };
  });
  const sending = send({ draftId });
  await started.promise;
  const save = Effect.runPromise(drafts.saveDraft({ ...params, draftId }));
  release.resolve();
  await sending;
  expect(await save).toEqual({ gone: true, draftId });
  expect(provider.saveDraft).not.toHaveBeenCalled();
});

it("keeps a confirmed delivery even when a sent-folder refresh is interrupted", async () => {
  const started = gate(),
    release = gate();
  provider.getSummaries.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return [];
  });
  const first = send();
  await started.promise;
  const snapshot = database.prepare("SELECT key,value FROM kv").all();
  release.resolve();
  expect(await first).toEqual(sent);
  database.exec("DELETE FROM kv");
  for (const row of snapshot)
    database.prepare("INSERT INTO kv(key, value) VALUES (?,?)").run(row.key, row.value);
  host();
  expect(await send()).toEqual(sent);
  expect(provider.send).toHaveBeenCalledOnce();
});

it("keeps a server-accepted schedule from being submitted again if the cache failed", async () => {
  const scheduledAt = Date.now() + 60_000;
  provider.scheduleSend = vi.fn(async () => ({ messageId: "server" }));
  await Effect.runPromise(listSchedules());
  database.exec(
    "CREATE TRIGGER refusal BEFORE INSERT ON mail_schedule WHEN new.state='pending' BEGIN SELECT RAISE(ABORT,'disk full'); END;",
  );
  expect(await send({ scheduledAt })).toEqual({ status: "uncertain" });
  expect(await send({ scheduledAt })).toEqual({ status: "uncertain" });
  expect(provider.scheduleSend).toHaveBeenCalledOnce();
  expect(await Effect.runPromise(listSchedules())).toMatchObject([
    { state: "failed", onServer: true },
  ]);
});

it("never duplicates a server schedule after the original caller leaves", async () => {
  const started = gate(),
    release = gate();
  provider.scheduleSend = vi.fn(async () => {
    started.resolve();
    await release.promise;
    return { messageId: "server" };
  });
  const request = { ...params, scheduledAt: Date.now() + 60_000 };
  const caller = new AbortController();
  const first = Effect.runPromiseExit(delivery.scheduleMessage(request), { signal: caller.signal });
  await started.promise;
  caller.abort();
  const retry = Effect.runPromise(delivery.scheduleMessage(request));
  release.resolve();
  await first;
  expect(await retry).toEqual({ status: "scheduled" });
  expect(provider.scheduleSend).toHaveBeenCalledOnce();
  expect(await Effect.runPromise(listSchedules())).toHaveLength(1);
});

it("remembers a provider's replacement draft id as well as the one that was opened", async () => {
  provider.saveDraft.mockResolvedValueOnce({ draftId: "replacement" });
  expect(await send({ draftId: "original" })).toEqual(sent);
  expect(provider.sendDraft).toHaveBeenCalledWith(
    params.accountId,
    "replacement",
    expect.any(Object),
  );
  host();
  expect(await send({ sessionKey: "another", draftId: "replacement" })).toEqual(sent);
  expect(await send({ sessionKey: "third", draftId: "original" })).toEqual(sent);
  expect(provider.sendDraft).toHaveBeenCalledOnce();
  expect(provider.saveDraft).toHaveBeenCalledOnce();
});

it("passes the revision of the last save to provider cleanup", async () => {
  provider.saveDraft.mockResolvedValueOnce({ draftId: "draft", messageId: "new-version" });
  expect(await send({ draftId: "draft", expectRevision: "draft-message" })).toEqual(sent);
  expect(provider.sendDraft).toHaveBeenCalledWith(params.accountId, "draft", expect.any(Object), {
    expectRevision: "new-version",
  });
});

it("protects the draft created during an ambiguous send, then allows a restored edit", async () => {
  provider.send.mockRejectedValueOnce(new SendUncertain({ draftId: "provider-draft" }));
  expect(await send()).toEqual({ status: "uncertain" });
  host();
  const secondWindow = { sessionKey: "another", draftId: "provider-draft" };
  expect(await send(secondWindow)).toEqual({ status: "uncertain" });
  expect(provider.sendDraft).not.toHaveBeenCalled();
  await Effect.runPromise(cancelSchedule((await Effect.runPromise(listSchedules()))[0].id));
  expect(await send({ ...secondWindow, body: "Reviewed edit" })).toEqual(sent);
  expect(provider.sendDraft).toHaveBeenCalledOnce();
  expect(await send()).toEqual({ status: "uncertain" });
});

it("keeps the retry deadline when a rate-limited send saves a recovery draft", async () => {
  const refusal = new ProviderRateLimited({ message: "Refused", retryAt: Date.now() + 60_000 });
  provider.send.mockRejectedValueOnce(refusal);
  await expect(send()).rejects.toBe(refusal);
  expect(await send()).toEqual(sent);
  expect(provider.saveDraft).toHaveBeenCalledOnce();
  expect(provider.sendDraft).toHaveBeenCalledWith(params.accountId, "draft", expect.any(Object));
});

it("waits for an accepted autosave after its caller leaves before submitting its draft", async () => {
  const started = gate(),
    release = gate();
  provider.saveDraft.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
    return { draftId: "saved" };
  });
  const caller = new AbortController();
  const saving = Effect.runPromiseExit(drafts.saveDraft(params), { signal: caller.signal });
  await started.promise;
  caller.abort();
  const sending = send();
  release.resolve();
  await saving;
  expect(await sending).toEqual(sent);
  expect(provider.sendDraft).toHaveBeenCalledWith(params.accountId, "saved", expect.any(Object));
  expect(provider.send).not.toHaveBeenCalled();
});

it("checks an uncertain server schedule on the server before restoring a draft", async () => {
  provider.scheduleSend = vi.fn(async () => {
    throw new SendUncertain({ draftId: "held" });
  });
  provider.cancelScheduledSend.mockResolvedValueOnce("sent");
  const result = await send({ scheduledAt: Date.now() + 60_000 });
  expect(result).toEqual({ status: "uncertain" });
  const [entry] = await Effect.runPromise(listSchedules());
  expect(entry.onServer).toBe(true);
  expect(await Effect.runPromise(cancelSchedule(entry.id))).toBe("sent");
  expect(provider.cancelScheduledSend).toHaveBeenCalledWith(params.accountId, "held");
  expect(provider.saveDraft).not.toHaveBeenCalled();
});

it("keeps unfamiliar receipts without resubmitting a matching claim", async () => {
  const key = "deliveryReceipts:me";
  const future = { session: "future", drafts: ["draft"], result: { status: "future" } };
  await Effect.runPromise(setKv(key, JSON.stringify([null, future])));
  expect(await send()).toEqual(sent);
  expect(await send()).toEqual(sent);
  await expect(send({ sessionKey: "future" })).rejects.toThrow("already submitted");
  expect(provider.send).toHaveBeenCalledOnce();
  expect(JSON.parse((await Effect.runPromise(getKv(key)))!)).toContainEqual(future);
});

it("grants one delivery claim when composers race on the same draft", async () => {
  const { claimDelivery } = await import("@otter/extension-mail/core/storage/delivery-receipts");
  const claims = await Effect.runPromise(
    Effect.forEach(["one", "two"], (session) => claimDelivery("me", session, "draft", "digest"), {
      concurrency: 2,
    }),
  );
  expect(claims.filter((c) => "finish" in c)).toHaveLength(1);
  expect(claims.filter((c) => "prior" in c)).toEqual([{ prior: { status: "uncertain" } }]);
});
