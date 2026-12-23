import { mockHttp, mockTransport } from "@otter/runtime/testing";
import type { MailAccount, MessageDetail } from "@otter/contracts/mail-model";
import * as Effect from "effect/Effect";
import { events } from "@otter/extension-calendar/core/events";
import { calendarProvider } from "@otter/extension-calendar/core/providers/index";
import { getEvent } from "@otter/extension-calendar/core/calendar-store";
import { calendarRuntime, calendarSession } from "@otter/extension-calendar/core/session";
import { gmailProvider } from "@otter/extension-mail/core/providers/gmail/index";
import {
  selectedAttachmentBytes,
  selectedMessageLink,
  selectedSubject,
  selectMailFile,
} from "@otter/extension-mail/core/sharing";
import * as store from "@otter/extension-mail/core/storage/mail-store";
import {
  listSchedules,
  processDue,
  scheduleSend,
} from "@otter/extension-mail/core/sync/mail-schedule";
import { mailboxSession } from "@otter/runtime/connections/session";
import { gate } from "@otter/runtime/testing";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { startCore } from "../testing.ts";
import { boot, personal } from "./connection-host.ts";

const account: MailAccount = { ...personal, services: ["mail", "calendar"] };
const accountId = account.id;
const mail = { to: "team@example.test", subject: "Draft", body: "Ready" };
const message: MessageDetail = {
  id: "message",
  threadId: "thread",
  fromName: "Team",
  fromEmail: mail.to,
  to: accountId,
  subject: "Confidential",
  snippet: "",
  date: 1,
  unread: true,
  starred: false,
  labelIds: ["INBOX"],
  hasAttachments: false,
  bodyHtml: null,
  bodyText: mail.body,
  attachments: [],
};

async function open(preferences: Record<string, string> = {}) {
  const close = vi.fn();
  const watch = vi.fn((_id: string, _change: Effect.Effect<void>) =>
    Effect.never.pipe(Effect.ensuring(Effect.sync(close))),
  );
  gmailProvider.watch = watch;
  const sync = vi.spyOn(gmailProvider, "sync").mockReturnValue(Effect.void);
  const send = vi.spyOn(gmailProvider, "send").mockReturnValue(Effect.succeed({}));
  vi.spyOn(gmailProvider, "needsBackfill").mockReturnValue(Effect.succeed(false));
  vi.spyOn(gmailProvider.signatures!, "get").mockReturnValue(Effect.succeed(""));
  vi.spyOn(gmailProvider, "sendAs").mockReturnValue(Effect.succeed([]));
  const host = await boot([account], [], preferences, ["mail", "calendar"]);
  const setUi = (key: string, value: unknown) =>
    host.backend.invoke("preferences:setUi", { key, value: JSON.stringify(value) });
  const packages = (changes: Record<string, boolean>) => setUi("otter:modules", changes);
  const mailbox = (off: boolean) => setUi("mail:mailboxes", { off: off ? [accountId] : [] });
  return { ...host, sync, send, close, watch, packages, mailbox, setUi };
}

afterEach(() => {
  delete gmailProvider.watch;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const selection = { accountId, messageId: message.id };
const receipt = { id: "file", filename: "receipt.pdf", mimeType: "application/pdf", size: 3 };

it("shares only the requested fields of a selected message from an active mailbox", async () => {
  const { mailbox, packages } = await open();
  await expect(Effect.runPromise(selectedMessageLink(selection))).rejects.toThrow(
    "no longer available",
  );
  Effect.runSync(store.upsertMessageDetails(accountId, [message]));
  await expect(Effect.runPromise(selectedSubject(selection))).resolves.toBe(message.subject);
  await expect(Effect.runPromise(selectedMessageLink(selection))).resolves.toBe(
    "https://mail.otterware.app/one%40example.test/INBOX/message",
  );
  const read = selectMailFile(selection);
  await expect(Effect.runPromise(read)).resolves.toEqual({
    subject: message.subject,
    bodyHtml: null,
    bodyText: message.bodyText,
  });
  await mailbox(true);
  expect(() => selectMailFile(selection)).toThrow("no longer available");
  await expect(Effect.runPromise(selectedSubject(selection))).rejects.toThrow(
    "no longer available",
  );
  await expect(Effect.runPromise(selectedMessageLink(selection))).rejects.toThrow(
    "no longer available",
  );
  await mailbox(false);
  await expect(Effect.runPromise(read)).rejects.toThrow();
  await expect(Effect.runPromise(selectedSubject(selection))).resolves.toBe(message.subject);
  await packages({ "extension:mail": false });
  expect(() => selectMailFile(selection)).toThrow("no longer available");
  await expect(Effect.runPromise(selectedSubject(selection))).rejects.toThrow(
    "no longer available",
  );
});

it("honors the host's choice to run Calendar alone even with a Mail grant", async () => {
  await boot([account], [], {}, ["calendar"]);
  expect(() => selectMailFile(selection)).toThrow("no longer available");
  await expect(Effect.runPromise(selectedMessageLink(selection))).rejects.toThrow(
    "no longer available",
  );
});

it("reads only a matching attachment and never substitutes the email for a missing file", async () => {
  await open();
  Effect.runSync(
    store.upsertMessageDetails(accountId, [
      { ...message, hasAttachments: true, attachments: [receipt] },
    ]),
  );
  const bytes = Uint8Array.of(1, 2, 3);
  const fetch = vi.spyOn(gmailProvider, "fetchAttachment").mockReturnValue(Effect.succeed(bytes));
  for (const attachmentId of ["", "other"]) {
    await expect(Effect.runPromise(selectMailFile({ ...selection, attachmentId }))).rejects.toThrow(
      "isn't on this email",
    );
  }
  expect(fetch).not.toHaveBeenCalled();
  await expect(
    Effect.runPromise(selectMailFile({ ...selection, attachmentId: receipt.id })),
  ).resolves.toEqual({
    subject: message.subject,
    attachment: { filename: receipt.filename, mimeType: receipt.mimeType, bytes },
  });
  expect(fetch).toHaveBeenCalledWith(accountId, message.id, receipt.id);
  await expect(
    Effect.runPromise(selectedAttachmentBytes({ ...selection, attachmentId: receipt.id })),
  ).resolves.toEqual(bytes);
  await expect(
    Effect.runPromise(selectedAttachmentBytes({ ...selection, attachmentId: "other" })),
  ).rejects.toThrow("isn't on this email");
});

it("retires an attachment read if the mailbox is switched off and back on", async () => {
  const { mailbox } = await open();
  Effect.runSync(
    store.upsertMessageDetails(accountId, [
      { ...message, hasAttachments: true, attachments: [receipt] },
    ]),
  );
  const started = gate();
  const release = gate();
  vi.spyOn(gmailProvider, "fetchAttachment").mockImplementation(() =>
    Effect.promise(async () => {
      started.resolve();
      await release.promise;
      return Uint8Array.of(1, 2, 3);
    }),
  );
  const pending = Effect.runPromise(selectMailFile({ ...selection, attachmentId: receipt.id }));
  await started.promise;
  await mailbox(true);
  await mailbox(false);
  release.resolve();
  await expect(pending).rejects.toThrow("sync cancelled");
});

function holdCalendarList(status: number) {
  const started = gate();
  const release = gate();
  const respond = mockTransport();
  let first = true;
  mockHttp(async (input: string | URL | Request, options?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (first && url.pathname.endsWith("/calendarList")) {
      first = false;
      started.resolve();
      await release.promise;
      if (status !== 200)
        return Response.json({ error: { message: "Request had insufficient scopes" } }, { status });
    }
    return respond(input, options);
  });
  return { started, release };
}

it("reports the latest grants when a sign-in finishes during a connection check", async () => {
  const { backend, grants, list } = await open();
  const { started, release } = holdCalendarList(200);
  const pending = list();
  await started.promise;
  grants.set(accountId, ["calendar"]);
  await backend.invoke("connections:reauthorize", {
    owner: null,
    provider: "google",
    id: accountId,
  });
  const latest = await list();
  release.resolve();
  expect(latest[0]?.resources[0]).toMatchObject({ kind: "mail", granted: false });
  expect(await pending).toEqual(latest);
});

it("ignores an old calendar check after a newer sync succeeds", async () => {
  const { backend, list, setUi } = await open();
  const { started, release } = holdCalendarList(403);
  const pending = list();
  await started.promise;
  await setUi("calendar:off", [accountId]);
  await setUi("calendar:off", []);
  await backend.invoke("calendar:sync");
  await vi.waitFor(() =>
    expect(Effect.runSync(getEvent(accountId, "primary", "event"))).toBeTruthy(),
  );
  release.resolve();
  expect((await pending)[0]?.resources[1]?.needs).toEqual([]);
  expect((await list())[0]?.resources[1]?.needs).toEqual([]);
});

it.each(["calendar", "mail"] as const)(
  "disconnecting from a %s-only host also clears the other resource before reconnect",
  async (kind) => {
    const { platform, db, send, backend } = await open();
    await vi.waitFor(() =>
      expect(Effect.runSync(getEvent(accountId, "primary", "event"))).toBeTruthy(),
    );
    await Effect.runPromise(scheduleSend(accountId, mail, Date.now() + 60_000));
    await backend.shutdown();

    const partial = await startCore(platform, [], { modules: [kind] });
    try {
      await partial.invoke("connections:disconnect", {
        owner: null,
        provider: "google",
        id: accountId,
      });
      expect(db.prepare("SELECT 1 FROM mail_schedule").get()).toBeUndefined();
      expect(db.prepare("SELECT 1 FROM calendar_events").get()).toBeUndefined();
    } finally {
      await partial.shutdown();
    }

    mockHttp(async () => {
      throw new Error("Offline");
    });
    const restored = await startCore(platform);
    try {
      await restored.invoke("connections:connect", {
        owner: null,
        provider: "google",
        services: ["mail", "calendar"],
      });
      db.exec("UPDATE mail_schedule SET dueAt=0");
      await Effect.runPromise(processDue);
      expect(send).not.toHaveBeenCalled();
      expect(Effect.runSync(getEvent(accountId, "primary", "event"))).toBeFalsy();
    } finally {
      await restored.shutdown();
    }
  },
);

it("starts from disabled packages without syncing and opens just the requested package", async () => {
  const { backend, db, sync, network, packages, watch, list } = await open({
    "otter:modules": JSON.stringify({ "extension:mail": false, "extension:calendar": false }),
  });
  await vi.waitFor(() =>
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name='mail_schedule'").get()).toBeTruthy(),
  );
  expect((await list())[0]?.resources).toMatchObject([
    { kind: "mail", granted: true, enabled: false },
    { kind: "calendar", granted: true, enabled: false },
  ]);
  expect(sync).not.toHaveBeenCalled();
  expect(watch).not.toHaveBeenCalled();
  expect(network).toEqual([]);
  await expect(backend.invoke("gmail:syncAccount", { accountId })).rejects.toThrow("disabled");
  await packages({ "extension:mail": false });
  await vi.waitFor(() =>
    expect(Effect.runSync(getEvent(accountId, "primary", "event"))).toBeTruthy(),
  );
  expect(sync).not.toHaveBeenCalled();
  await packages({});
  await vi.waitFor(() => expect(sync).toHaveBeenCalledOnce());
  expect(watch).toHaveBeenCalledOnce();
});

it("retires Mail reads when authorization loses Mail but keeps the shared sign-in", async () => {
  const { backend, sync, close, grants, watch, list } = await open();
  await vi.waitFor(() => expect(sync).toHaveBeenCalledOnce());
  const connection = mailboxSession(accountId);
  const old = sync.mock.calls[0]![1];
  const reauthorize = () =>
    backend.invoke("connections:reauthorize", {
      provider: "google",
      id: accountId,
      owner: null,
    });
  grants.set(accountId, ["calendar"]);
  await reauthorize();
  expect(connection.current()).toBe(true);
  expect(old.assertActive).toThrow();
  expect(close).toHaveBeenCalledOnce();
  expect((await list())[0]?.resources).toMatchObject([
    { kind: "mail", granted: false, enabled: false },
    { kind: "calendar", granted: true, enabled: true },
  ]);
  await expect(
    backend.invoke("gmail:getMessage", { accountId, messageId: message.id }),
  ).rejects.toThrow("turned off");
  await vi.waitFor(() =>
    expect(Effect.runSync(getEvent(accountId, "primary", "event"))).toBeTruthy(),
  );
  grants.set(accountId, ["mail", "calendar"]);
  await reauthorize();
  await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(2));
  expect(watch).toHaveBeenCalledTimes(2);
  expect(connection.current()).toBe(true);
});

it("drops a Calendar result from before a resource switch while Mail remains active", async () => {
  const { setUi, sync, close } = await open();
  await vi.waitFor(() =>
    expect(Effect.runSync(getEvent(accountId, "primary", "event"))).toBeTruthy(),
  );
  const old = Effect.runSync(getEvent(accountId, "primary", "event"))!;
  const started = gate(),
    release = gate();
  vi.spyOn(calendarProvider(accountId)!, "getEvent").mockImplementation(() =>
    Effect.promise(async () => {
      started.resolve();
      await release.promise;
      return old;
    }),
  );
  const result = Effect.runPromise(events.get({ accountId, eventId: "event" }));
  await started.promise;
  await setUi("calendar:off", [accountId]);
  await setUi("calendar:off", []);
  release.resolve();
  await expect(result).rejects.toThrow("calendar changed");
  expect(close).not.toHaveBeenCalled();
  expect(sync.mock.calls[0]![1].assertActive).not.toThrow();
});

it("does not cache labels returned by a previously disabled mailbox", async () => {
  const { backend, mailbox } = await open();
  const started = gate(),
    release = gate();
  vi.spyOn(gmailProvider, "listLabels").mockImplementation(() =>
    Effect.promise(async () => {
      started.resolve();
      await release.promise;
      return [{ id: "old", name: "Previous", type: "user" as const }];
    }),
  );
  const result = backend.invoke("gmail:listLabels", { accountId });
  await started.promise;
  await mailbox(true);
  await mailbox(false);
  release.resolve();
  await expect(result).rejects.toThrow();
  expect(Effect.runSync(store.getLabels(accountId))).toEqual([]);
});

it("owns watches, pushes and reminders independently and keeps hidden workspaces running", async () => {
  const { backend, platform, sync, watch, close, resumes, packages } = await open();
  await vi.waitFor(() => {
    expect(sync).toHaveBeenCalledOnce();
    expect(Effect.runSync(getEvent(accountId, "primary", "event"))).toBeTruthy();
  });
  const calendar = calendarSession(accountId);
  const connection = mailboxSession(accountId);
  const initial = resumes.size;
  const push = watch.mock.calls[0]![1];
  await packages({ mail: false, calendar: false });
  expect(close).not.toHaveBeenCalled();
  await Effect.runPromise(push);
  await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(2));
  expect(watch).toHaveBeenCalledOnce();
  await packages({ "extension:mail": false });
  await vi.waitFor(() => expect(resumes.size).toBe(initial - 1));
  expect(close).toHaveBeenCalledOnce();
  expect(calendar.current()).toBe(true);
  expect(connection.current()).toBe(true);
  await backend.invoke("calendar:sync");
  await expect(backend.invoke("gmail:syncAccount", { accountId })).rejects.toThrow("disabled");
  await Effect.runPromise(push);
  await packages({ "extension:calendar": false });
  await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(3));
  expect(resumes.size).toBe(initial);
  expect(watch).toHaveBeenCalledTimes(2);
  expect(calendar.current()).toBe(false);
  expect(calendarRuntime.current().accounts.size).toBe(0);
  expect(platform.showUpcoming).toHaveBeenLastCalledWith([]);
  expect(connection.current()).toBe(true);
  expect(close).toHaveBeenCalledOnce();
  await expect(backend.invoke("calendar:sync")).rejects.toThrow("disabled");
  await packages({});
  await vi.waitFor(() =>
    expect(Effect.runSync(getEvent(accountId, "primary", "event"))).toBeTruthy(),
  );
  expect(calendarSession(accountId)).not.toBe(calendar);
  expect(watch).toHaveBeenCalledTimes(2);
  expect(resumes.size).toBe(initial);
});

it("blocks a disabled mailbox across direct reads, writes, multi-account search and contacts", async () => {
  const { backend, mailbox, sync, close, watch } = await open();
  await vi.waitFor(() => expect(sync).toHaveBeenCalledOnce());
  const lookup = { accountId, messageId: message.id };
  const search = () => backend.invoke("gmail:searchMessages", { q: "Confidential" });
  const contacts = () => backend.invoke("gmail:suggestContacts", { q: "team" });
  Effect.runSync(store.upsertMessageDetails(accountId, [message]));
  expect(await search()).toMatchObject({ messages: [{ id: message.id }] });
  expect(await contacts()).toMatchObject([{ email: mail.to }]);
  const calendar = calendarSession(accountId);
  await mailbox(true);
  await expect(backend.invoke("gmail:getMessage", lookup)).rejects.toThrow("turned off");
  await expect(backend.invoke("gmail:sendMessage", { accountId, ...mail })).rejects.toThrow(
    "turned off",
  );
  expect(await backend.invoke("gmail:getCachedMessages", { items: [lookup] })).toEqual({
    messages: [],
    threads: [],
  });
  expect(await search()).toMatchObject({ messages: [] });
  expect(await contacts()).toEqual([]);
  expect(close).toHaveBeenCalledOnce();
  expect(calendar.current()).toBe(true);
  await mailbox(false);
  await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(2));
  expect(watch).toHaveBeenCalledTimes(2);
  expect(await backend.invoke("gmail:getMessage", lookup)).toMatchObject({
    subject: message.subject,
  });
});

it("cancels the old read and rejects stale sync callbacks across a rapid mailbox toggle", async () => {
  const { backend, mailbox, sync } = await open();
  const started = gate();
  const abort = vi.fn();
  vi.spyOn(gmailProvider, "getMessage").mockReturnValue(
    Effect.sync(started.resolve).pipe(
      Effect.andThen(Effect.never),
      Effect.onInterrupt(() => Effect.sync(abort)),
    ),
  );
  await vi.waitFor(() => expect(sync).toHaveBeenCalledOnce());
  const previous = sync.mock.calls[0]![1];
  const pending = backend.invoke("gmail:getMessage", { accountId, messageId: message.id });
  await started.promise;
  await mailbox(true);
  await mailbox(false);
  await expect(pending).resolves.toBeNull();
  expect(abort).toHaveBeenCalledOnce();
  expect(previous.assertActive).toThrow();
  expect(previous.bumpRevision).toThrow();
  await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(2));
  expect(sync.mock.calls[1]![1].assertActive).not.toThrow();
});

it("leaves due local schedules pending while Mail or its resource is off", async () => {
  const { backend, db, send, sync, packages, mailbox } = await open();
  await vi.waitFor(() => expect(sync).toHaveBeenCalledOnce());
  await Effect.runPromise(scheduleSend(accountId, mail, Date.now() + 60_000));
  await mailbox(true);
  db.exec("UPDATE mail_schedule SET dueAt=0");
  await Effect.runPromise(processDue);
  expect(send).not.toHaveBeenCalled();
  expect(await backend.invoke("gmail:listSchedules")).toEqual([]);
  await packages({ "extension:mail": false });
  await mailbox(false);
  await Effect.runPromise(processDue);
  expect(send).not.toHaveBeenCalled();
  expect(Effect.runSync(listSchedules())).toMatchObject([{ state: "pending" }]);
  await packages({});
  await vi.waitFor(() => expect(Effect.runSync(listSchedules())).toEqual([]));
  expect(send).toHaveBeenCalledOnce();
});

it.each(["manual", "resume"])(
  "does not recover or replay a scheduled send already accepted by the provider (%s)",
  async (source) => {
    const { db, sync, send, packages, resumes } = await open();
    await vi.waitFor(() => expect(sync).toHaveBeenCalledOnce());
    const started = gate(),
      release = gate();
    send.mockImplementationOnce(() =>
      Effect.promise(async () => {
        started.resolve();
        await release.promise;
        return {};
      }),
    );
    await Effect.runPromise(scheduleSend(accountId, mail, Date.now() + 60_000));
    db.exec("UPDATE mail_schedule SET dueAt=0");
    const pending = source === "manual" ? Effect.runPromise(processDue) : undefined;
    if (!pending) for (const resume of resumes) resume();
    await started.promise;
    try {
      await packages({ "extension:mail": false });
      await packages({});
      if (pending) await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(2));
      expect(Effect.runSync(listSchedules())).toMatchObject([{ state: "running" }]);
    } finally {
      release.resolve();
    }
    await pending;
    await vi.waitFor(() => expect(sync).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(Effect.runSync(listSchedules())).toEqual([]));
    expect(send).toHaveBeenCalledOnce();
  },
);

it("reports confirmed delivery after Mail was disabled and re-enabled", async () => {
  const { backend, send, packages } = await open();
  const started = gate(),
    release = gate();
  send.mockImplementationOnce(() =>
    Effect.promise(async () => {
      started.resolve();
      await release.promise;
      return {};
    }),
  );
  const request = { ...mail, accountId, sessionKey: "composer" };
  const pending = backend.invoke("gmail:sendMessage", request);
  await started.promise;
  try {
    await packages({ "extension:mail": false });
    await packages({});
  } finally {
    release.resolve();
  }
  await expect(pending).resolves.toMatchObject({ status: "sent" });
  expect(await backend.invoke("gmail:sendMessage", request)).toMatchObject({ status: "sent" });
  expect(send).toHaveBeenCalledOnce();
});
