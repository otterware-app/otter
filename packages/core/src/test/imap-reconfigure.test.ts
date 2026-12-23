import { mailProvider } from "./mail-provider.ts";
import { DatabaseSync } from "node:sqlite";
import type { ImapSettings } from "@otter/contracts/mail";
import type { MessageDetail } from "@otter/contracts/mail-model";
import * as Effect from "effect/Effect";
import { beforeEach, afterEach, expect, it, vi } from "vite-plus/test";

import { addAccount, assertMailboxActive } from "@otter/runtime/connections/account-store";
import { getImapPassword, setImapPassword } from "@otter/runtime/connections/imap-passwords";
import { addImapAccount } from "@otter/extension-mail/core/operations/imap-accounts";
import {
  imapAccess,
  noteSignInFailure,
} from "@otter/extension-mail/core/providers/imap/connection";
import { MailProtocolError } from "@otter/extension-mail/core/protocols/index";
import { mailboxSession } from "@otter/runtime/connections/session";
import {
  getAttachmentBytes,
  hasCachedAttachment,
} from "@otter/extension-mail/core/storage/attachment-cache";
import { claimDelivery } from "@otter/extension-mail/core/storage/delivery-receipts";
import * as store from "@otter/extension-mail/core/storage/mail-store";
import { listSchedules } from "@otter/extension-mail/core/sync/mail-schedule";
import { type Platform } from "@otter/runtime/platform";
import { setTestHost } from "@otter/runtime/test-host";
import { gate } from "@otter/runtime/testing";

const fetchAttachment = vi.hoisted(() => vi.fn<() => Promise<Uint8Array>>());
vi.mock("@otter/extension-mail/core/providers/index", () => ({
  capabilitiesOf: () => null,
  providerFor: () => mailProvider({ fetchAttachment }),
}));
vi.mock("@otter/runtime/connections/linked-accounts", () => ({
  accountAdded: () => Effect.void,
  recordOf: () => Effect.succeed(null),
}));
vi.mock("@otter/extension-mail/core/protocols/index", async (original) => ({
  ...(await original<typeof import("@otter/extension-mail/core/protocols/index")>()),
  connectImap: () => Effect.succeed({ logout: () => Effect.void }),
  connectSmtp: () => Effect.succeed({ quit: () => Effect.void }),
}));
vi.mock("@otter/extension-mail/core/sync/mail-sync", async (original) => ({
  ...(await original<typeof import("@otter/extension-mail/core/sync/mail-sync")>()),
  syncAccount: () => Effect.void,
}));

const id = "mail@example.test";
const other = "other@example.test";
const initial: ImapSettings = {
  username: "owner",
  imap: { host: "old.example.test", port: 993, security: "tls" },
  smtp: { host: "old.example.test", port: 465, security: "tls" },
};
const message: MessageDetail = {
  id: "INBOX:1:1",
  threadId: "thread",
  date: 1,
  fromName: "",
  fromEmail: id,
  to: id,
  subject: "Original",
  snippet: "",
  unread: true,
  starred: false,
  labelIds: ["INBOX"],
  hasAttachments: true,
  bodyHtml: null,
  bodyText: "Cached",
  attachments: [],
};
const bytes = (accountId = id) => getAttachmentBytes(accountId, message.id, "part");
const configure = (imap: ImapSettings, password = "new") =>
  Effect.runPromise(addImapAccount({ email: id, name: "Owner", imap, password }));
let db: DatabaseSync;
const files = new Map<string, Uint8Array>();
const secrets = new Map<string, string>();
const savePassword = vi.fn(async (key: string, value: string) => {
  secrets.set(key, value);
});
const recovery = "mail-draft-recovery/local/example.json";

beforeEach(async () => {
  files.clear();
  secrets.clear();
  db = new DatabaseSync(":memory:");
  files.set(recovery, Uint8Array.of(7));
  fetchAttachment.mockReset().mockResolvedValue(Uint8Array.of(1));
  setTestHost({
    database: () => db,
    files: {
      read: async (path: string) => files.get(path) ?? null,
      write: async (path: string, value: string | Uint8Array) => {
        files.set(path, typeof value === "string" ? new TextEncoder().encode(value) : value);
      },
      list: async (dir: string) =>
        [...files]
          .filter(([key]) => key.startsWith(dir + "/"))
          .map(([key, data]) => ({
            name: key.slice(dir.length + 1),
            modifiedAt: 1,
            size: data.length,
          })),
      remove: async (path: string) => {
        files.delete(path);
      },
    },
    secrets: {
      get: async (key: string) => secrets.get(key) ?? null,
      set: savePassword,
      delete: async (key: string) => {
        secrets.delete(key);
      },
    },
    broadcast: vi.fn(),
    log: vi.fn(),
  } as unknown as Platform);
  await Effect.runPromise(
    addAccount({ id, email: id, name: "Owner", provider: "imap", imap: initial }),
  );
  await Effect.runPromise(setImapPassword(id, "old"));
  for (const accountId of [id, other]) {
    await Effect.runPromise(store.upsertMessageDetail(accountId, message));
    await Effect.runPromise(store.setKv("imapSync:" + accountId, "cursor"));
    await Effect.runPromise(store.setKv(`unsubscribed:${accountId}:sender@example.test`, "1"));
    await Effect.runPromise(bytes(accountId));
  }
  await Effect.runPromise(claimDelivery(id, "sent", "draft", "digest"));
  await Effect.runPromise(listSchedules());
  db.prepare(
    "INSERT INTO mail_schedule (id,accountId,kind,dueAt,state,subject,payload) VALUES ('pending',?,'send',1,'pending','Private','payload')",
  ).run(id);
});
afterEach(() => db.close());

it.each([
  { ...initial, imap: { ...initial.imap, host: "different.example.test" } },
  { ...initial, username: "Owner" },
  { ...initial, smtp: { ...initial.smtp, port: 587 } },
])("isolates old IMAP provider data for a different endpoint (%#)", async (settings) => {
  const prior = mailboxSession(id);
  const old = await Effect.runPromise(imapAccess(id));
  await configure(settings, "old");
  expect(prior.current()).toBe(false);
  expect(await Effect.runPromise(store.getMessageDetail(id, message.id))).toBeNull();
  expect(await Effect.runPromise(store.getKv("imapSync:" + id))).toBeNull();
  expect(await Effect.runPromise(hasCachedAttachment(id, message.id, "part"))).toBe(false);
  fetchAttachment.mockResolvedValue(Uint8Array.of(2));
  expect(await Effect.runPromise(bytes())).toEqual(Uint8Array.of(2));
  expect(await Effect.runPromise(bytes(other))).toEqual(Uint8Array.of(1));
  expect((await Effect.runPromise(store.getMessageDetail(other, message.id)))?.subject).toBe(
    "Original",
  );
  expect(await Effect.runPromise(store.getKv("imapSync:" + other))).toBe("cursor");
  expect(await Effect.runPromise(store.getKv(`unsubscribed:${id}:sender@example.test`))).toBeNull();
  expect(await Effect.runPromise(store.getKv(`unsubscribed:${other}:sender@example.test`))).toBe(
    "1",
  );
  expect(files.get(recovery)).toEqual(Uint8Array.of(7));
  expect(await Effect.runPromise(claimDelivery(id, "sent", "draft", "digest"))).toEqual({
    prior: { status: "uncertain" },
  });
  expect(await Effect.runPromise(listSchedules())).toEqual([
    expect.objectContaining({ state: "failed", subject: "Scheduled message" }),
  ]);
  expect(db.prepare("SELECT payload FROM mail_schedule").get()?.payload).toBe("payload");
  noteSignInFailure(id, old, new MailProtocolError("old refusal", "auth"));
  expect(getImapPassword(id)).toBe("old");
  await configure(initial);
  expect((await Effect.runPromise(listSchedules()))[0]).toMatchObject({
    state: "failed",
    subject: "Private",
  });
});

it("retains cached mail and attachments for a password-only reconnect", async () => {
  const prior = mailboxSession(id);
  await configure({ ...initial, imap: { ...initial.imap, host: "OLD.EXAMPLE.TEST" } });
  expect(prior.current()).toBe(true);
  expect((await Effect.runPromise(store.getMessageDetail(id, message.id)))?.subject).toBe(
    "Original",
  );
  expect(await Effect.runPromise(hasCachedAttachment(id, message.id, "part"))).toBe(true);
  expect((await Effect.runPromise(listSchedules()))[0]?.state).toBe("pending");
  expect(await Effect.runPromise(store.getKv(`unsubscribed:${id}:sender@example.test`))).toBe("1");
  expect(getImapPassword(id)).toBe("new");
});

it("rejects mail I/O started while the new keychain entry is being committed", async () => {
  const pending = gate(),
    release = gate();
  savePassword.mockImplementationOnce(async (key, value) => {
    pending.resolve();
    await release.promise;
    secrets.set(key, value);
  });
  const changing = configure({ ...initial, username: "second" });
  await pending.promise;
  const interim = mailboxSession(id);
  expect(() => assertMailboxActive(id)).toThrow("being reconfigured");
  await expect(Effect.runPromise(imapAccess(id))).rejects.toThrow("being reconfigured");
  release.resolve();
  await changing;
  expect(interim.current()).toBe(false);
  expect(() => assertMailboxActive(id)).not.toThrow();
  expect(await Effect.runPromise(imapAccess(id))).toMatchObject({
    settings: { username: "second" },
    password: "new",
  });
});
