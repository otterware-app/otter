import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { DatabaseSync } from "node:sqlite";

import { onTestFinished, afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { Platform, SqlDatabase } from "@otter/runtime/platform";
import { FakeStream, tagOf } from "@otter/extension-mail/core/protocols/test/fake-stream";
import type { MailAccount } from "@otter/contracts/mail-model";

// Gmail's pacing spreads a first sync of more than a few messages over seconds.
vi.mock("@otter/extension-mail/core/providers/gmail/quota", async (original) => ({
  ...(await original<typeof import("@otter/extension-mail/core/providers/gmail/quota")>()),
  takeQuota: () => Effect.void,
}));

const readDraftBody = S.decodeUnknownSync(
  S.NullishOr(
    S.Struct({
      message: S.optional(S.Struct({ raw: S.optional(S.String), threadId: S.optional(S.String) })),
    }),
  ),
);
const readId = S.decodeUnknownSync(S.Struct({ id: S.String }));
const readIds = S.decodeUnknownSync(S.Struct({ ids: S.Array(S.String) }));
const readChange = S.decodeUnknownSync(
  S.Struct({
    addLabelIds: S.mutable(S.Array(S.String)),
    removeLabelIds: S.mutable(S.Array(S.String)),
  }),
);
const GMAIL = "gmail.googleapis.com";
const account: MailAccount = { id: "me@gmail.test", email: "me@gmail.test", name: "Me" };

type Mail = {
  id: string;
  threadId: string;
  labelIds: string[];
  date: number;
  subject: string;
  header?: string;
};
type Ref = { message: { id: string; threadId: string; labelIds: string[] } };
type HistoryEntry = {
  id: string;
  messagesAdded?: Ref[];
  messagesDeleted?: Ref[];
  labelsAdded?: (Ref & { labelIds: string[] })[];
  labelsRemoved?: (Ref & { labelIds: string[] })[];
};

const SYSTEM_LABELS = ["INBOX", "UNREAD", "STARRED", "SENT", "SPAM", "TRASH", "DRAFT"];

let labels: { id: string; name: string; type: "system" | "user" }[];
let mail: Map<string, Mail>;
let historyId: number;
let history: HistoryEntry[];
let historyFloor: number;
let fetches: { id: string; format: string }[];
let threadFetches: string[];
let listings: (string | null)[];
let pageSize: number;
let modifies: { threadId: string; body: unknown }[];
let refuse: Set<string>;
let deletedForever: string[];
let drafts: Map<string, string>;
let posted: string[];
let raws: string[];
/** Answers the next matching request with `status`; with `apply`, after doing it anyway. */
let failures: { method: string; path: string; status: number; apply?: boolean }[];
/** While set, the first fetch of each of `ids` answers as of the request, but only once `until` resolves. */
let hold: { ids: string[]; until: Promise<void> } | null;
const held = new Set<string>();

const ref = (m: Mail): Ref => ({
  message: { id: m.id, threadId: m.threadId, labelIds: [...m.labelIds] },
});

function deliver(id: string, labelIds: string[], date = Date.now(), threadId = id): Mail {
  const m: Mail = { id, threadId, labelIds, date, subject: `Subject ${id}` };
  mail.set(id, m);
  history.push({ id: String(++historyId), messagesAdded: [ref(m)] });
  return m;
}

function relabel(id: string, add: string[], remove: string[]): void {
  const m = mail.get(id)!;
  m.labelIds = [...m.labelIds.filter((l) => !remove.includes(l)), ...add];
  history.push({
    id: String(++historyId),
    ...(add.length ? { labelsAdded: [{ ...ref(m), labelIds: add }] } : {}),
    ...(remove.length ? { labelsRemoved: [{ ...ref(m), labelIds: remove }] } : {}),
  });
}

function remove(id: string): void {
  const m = mail.get(id)!;
  mail.delete(id);
  history.push({ id: String(++historyId), messagesDeleted: [ref(m)] });
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const base64url = (text: string) => Buffer.from(text).toString("base64url");

function resource(m: Mail, format: string) {
  const headers = [
    { name: "From", value: "Sender <sender@example.test>" },
    { name: "Subject", value: m.subject },
    { name: "Message-ID", value: `<${m.id}@example.test>` },
  ];
  return {
    id: m.id,
    threadId: m.threadId,
    labelIds: [...m.labelIds],
    internalDate: String(m.date),
    snippet: m.subject,
    payload:
      format === "full"
        ? { mimeType: "text/plain", headers, body: { data: base64url(`Body of ${m.id}`) } }
        : { headers },
  };
}

function newMessage(raw: string | undefined, labelIds: string[], threadId?: string): Mail {
  const text = raw ? Buffer.from(raw, "base64url").toString() : "";
  const id = `m${++historyId}`;
  const m = deliver(id, labelIds, Date.now(), threadId ?? id);
  m.subject = /^Subject: (.*)$/m.exec(text)?.[1] ?? "";
  m.header = /^Message-ID: (.*)$/m.exec(text)?.[1]?.trim();
  raws.push(text);
  return m;
}

function draftsApi(method: string, path: string, body: unknown): Response | null {
  const message = readDraftBody(body)?.message;
  if (path === "/drafts" && method === "POST") {
    const m = newMessage(message?.raw, ["DRAFT"], message?.threadId);
    const id = `d${historyId}`;
    drafts.set(id, m.id);
    return json({ id, message: { id: m.id, threadId: m.threadId } });
  }
  if (path === "/drafts" && method === "GET") {
    return json({
      drafts: [...drafts].map(([id, messageId]) => ({
        id,
        message: { id: messageId, threadId: mail.get(messageId)?.threadId },
      })),
    });
  }
  if (path === "/drafts/send" && method === "POST") {
    const id = readId(body).id;
    const old = drafts.get(id);
    if (!old) return json({ error: { message: "Not Found" } }, 404);
    drafts.delete(id);
    remove(old);
    const m = newMessage(message?.raw, ["SENT"], message?.threadId);
    return json({ id: m.id, threadId: m.threadId, labelIds: m.labelIds });
  }
  if (path === "/messages/send" && method === "POST") {
    const m = newMessage(message?.raw, ["SENT"], message?.threadId);
    return json({ id: m.id, threadId: m.threadId, labelIds: m.labelIds });
  }
  const one = /^\/drafts\/([^/]+)$/.exec(path);
  if (!one) return null;
  const old = drafts.get(one[1]!);
  if (!old) return json({ error: { message: "Not Found" } }, 404);
  if (method === "GET") return json({ id: one[1], message: { id: old } });
  remove(old);
  if (method === "DELETE") {
    drafts.delete(one[1]!);
    return new Response(null, { status: 204 });
  }
  const m = newMessage(message?.raw, ["DRAFT"], message?.threadId);
  drafts.set(one[1]!, m.id);
  return json({ id: one[1], message: { id: m.id, threadId: m.threadId } });
}

async function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
  if (url.host !== GMAIL) return json({ error: "not in this test" }, 404);
  const path = url.pathname.replace("/gmail/v1/users/me", "");
  const method = init?.method ?? "GET";
  const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
  if (method !== "GET") posted.push(`${method} ${path}`);
  const failure = failures.findIndex((f) => f.method === method && f.path === path);
  if (failure >= 0) {
    const [f] = failures.splice(failure, 1);
    if (f!.apply) draftsApi(method, path, body);
    return json({ error: { message: "Lost." } }, f!.status);
  }
  const answer = draftsApi(method, path, body);
  if (answer) return answer;
  const q = /^rfc822msgid:(\S+) in:sent$/.exec(url.searchParams.get("q") ?? "");
  if (path === "/messages" && q) {
    const found = [...mail.values()].filter(
      (m) => m.header === q[1] && m.labelIds.includes("SENT"),
    );
    return json({ messages: found.map((m) => ({ id: m.id, threadId: m.threadId })) });
  }

  if (path === "/messages/batchDelete" && init?.method === "POST") {
    const { ids } = readIds(body);
    for (const id of ids) {
      deletedForever.push(id);
      mail.delete(id);
    }
    return new Response(null, { status: 204 });
  }

  const modify = path.match(/^\/threads\/([^/]+)\/modify$/);
  if (modify && init?.method === "POST") {
    const body = readChange(JSON.parse(String(init.body)));
    modifies.push({ threadId: modify[1]!, body });
    for (const m of mail.values()) {
      if (m.threadId === modify[1]) relabel(m.id, body.addLabelIds, body.removeLabelIds);
    }
    return json({ id: modify[1] });
  }

  if (path === "/profile") {
    return json({ historyId: String(historyId), messagesTotal: mail.size });
  }
  if (path === "/history") {
    const start = Number(url.searchParams.get("startHistoryId"));
    if (start < historyFloor)
      return json({ error: { message: "Requested entity was not found." } }, 404);
    return json({
      history: history.filter((h) => Number(h.id) > start),
      historyId: String(historyId),
    });
  }
  if (path === "/messages") {
    const labelIds = url.searchParams.getAll("labelIds");
    if (labelIds.length === 0) listings.push(url.searchParams.get("pageToken"));
    const all = [...mail.values()]
      .filter((m) => labelIds.every((l) => m.labelIds.includes(l)))
      .sort((a, b) => b.date - a.date);
    const size = Math.min(pageSize, Number(url.searchParams.get("maxResults") ?? 100));
    const offset = Number(url.searchParams.get("pageToken") ?? 0);
    const page = all.slice(offset, offset + size);
    return json({
      messages: page.map((m) => ({ id: m.id, threadId: m.threadId })),
      nextPageToken: offset + size < all.length ? String(offset + size) : undefined,
      resultSizeEstimate: all.length,
    });
  }
  const message = path.match(/^\/messages\/([^/]+)$/);
  if (message) {
    const id = message[1]!;
    const format = url.searchParams.get("format") ?? "full";
    fetches.push({ id, format });
    if (refuse.delete(id)) return json({ error: { message: "Not now." } }, 403);
    const m = mail.get(id);
    if (!m) return json({ error: { message: "Not Found" } }, 404);
    const body = resource(m, format);
    if (hold?.ids.includes(id) && !held.has(id)) {
      held.add(id);
      await hold.until;
    }
    return json(body);
  }
  const thread = path.match(/^\/threads\/([^/]+)$/);
  if (thread) {
    threadFetches.push(thread[1]!);
    const messages = [...mail.values()].filter((m) => m.threadId === thread[1]);
    const format = url.searchParams.get("format") ?? "full";
    return json({ id: thread[1], messages: messages.map((m) => resource(m, format)) });
  }
  if (path === "/labels") return json({ labels });
  const label = path.match(/^\/labels\/([^/]+)$/);
  if (label) {
    const id = label[1]!;
    const binned = (m: Mail) => m.labelIds.includes("SPAM") || m.labelIds.includes("TRASH");
    const counted = [...mail.values()].filter(
      (m) => m.labelIds.includes(id) && (id === "SPAM" || id === "TRASH" || !binned(m)),
    );
    const unread = counted.filter((m) => m.labelIds.includes("UNREAD")).length;
    return json({ id, messagesTotal: counted.length, messagesUnread: unread });
  }
  if (path === "/settings/sendAs") return json({ sendAs: [] });
  return json({ error: { message: "not in this test" } }, 404);
}

let imapOpen: boolean;
let imapLogins: number;

const IMAP_NAMES: Record<string, string> = {
  INBOX: "\\\\Inbox",
  SENT: "\\\\Sent",
  STARRED: "\\\\Starred",
  DRAFT: "\\\\Draft",
};

function imapFolder(name: string): Mail[] {
  const inFolder =
    name === "[Gmail]/Spam"
      ? (m: Mail) => m.labelIds.includes("SPAM")
      : name === "[Gmail]/Trash"
        ? (m: Mail) => m.labelIds.includes("TRASH")
        : (m: Mail) => !m.labelIds.includes("SPAM") && !m.labelIds.includes("TRASH");
  return [...mail.values()].filter(inFolder).sort((a, b) => a.date - b.date);
}

function internalDate(ms: number): string {
  const d = new Date(ms);
  const month = d.toLocaleString("en", { month: "short", timeZone: "UTC" });
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getUTCDate())}-${month}-${d.getUTCFullYear()} ${d.toISOString().slice(11, 19)} +0000`;
}

function gmailImap(): FakeStream {
  let selected: Mail[] = [];
  return new FakeStream(
    "* OK [CAPABILITY IMAP4rev1 SASL-IR AUTH=XOAUTH2 X-GM-EXT-1] Gimap\r\n",
    (line) => {
      const tag = tagOf(line);
      const command = line.slice(tag.length + 1).trim();
      if (command.startsWith("AUTHENTICATE")) {
        if (!imapOpen) return `${tag} NO [AUTHENTICATIONFAILED] IMAP access is disabled\r\n`;
        imapLogins++;
        return `${tag} OK [CAPABILITY IMAP4rev1 X-GM-EXT-1] Success\r\n`;
      }
      if (command.startsWith("LIST")) {
        return (
          '* LIST (\\HasNoChildren) "/" "INBOX"\r\n' +
          '* LIST (\\All \\HasNoChildren) "/" "[Gmail]/All Mail"\r\n' +
          '* LIST (\\HasNoChildren \\Junk) "/" "[Gmail]/Spam"\r\n' +
          '* LIST (\\HasNoChildren \\Trash) "/" "[Gmail]/Trash"\r\n' +
          `${tag} OK\r\n`
        );
      }
      if (command.startsWith("EXAMINE")) {
        selected = imapFolder(command.match(/"(.*)"/)![1]!);
        return `* ${selected.length} EXISTS\r\n* OK [UIDVALIDITY 1] UIDs\r\n${tag} OK [READ-ONLY]\r\n`;
      }
      if (command.startsWith("UID SEARCH")) {
        return `* SEARCH ${selected.map((_, i) => i + 1).join(" ")}\r\n${tag} OK\r\n`;
      }
      if (command.startsWith("UID FETCH")) {
        const uids = command
          .split(" ")[2]!
          .split(",")
          .flatMap((part) => {
            const [from, to = from] = part.split(":").map(Number);
            return Array.from({ length: to! - from! + 1 }, (_, i) => from! + i);
          });
        const lines = uids.map((uid) => {
          const m = selected[uid - 1]!;
          const header = `From: Sender <sender@example.test>\r\nSubject: ${m.subject}\r\n\r\n`;
          const names = m.labelIds
            .map((l) => IMAP_NAMES[l] ?? labels.find((x) => x.id === l && x.type === "user")?.name)
            .filter(Boolean)
            .map((name) => `"${name}"`);
          const flags = m.labelIds.includes("UNREAD") ? "()" : "(\\Seen)";
          return (
            `* ${uid} FETCH (UID ${uid} FLAGS ${flags} INTERNALDATE "${internalDate(m.date)}" ` +
            `X-GM-MSGID ${BigInt(`0x${m.id}`)} X-GM-THRID ${BigInt(`0x${m.threadId}`)} ` +
            `X-GM-LABELS (${names.join(" ")}) ` +
            `BODY[HEADER.FIELDS (FROM TO CC SUBJECT DATE MESSAGE-ID REFERENCES)] {${header.length}}\r\n${header})\r\n`
          );
        });
        return `${lines.join("")}${tag} OK\r\n`;
      }
      if (command.startsWith("LOGOUT")) return `* BYE\r\n${tag} OK\r\n`;
      return `${tag} OK\r\n`;
    },
  );
}

let notified: string[];

/** Stops writing messages after `killAfter` rows, as the app being killed would: what came before is kept. */
function killableDatabase() {
  const db = new DatabaseSync(":memory:");
  let left = Infinity;
  let writes = /^\s*INSERT INTO messages\s/;
  const database: SqlDatabase = {
    exec: (sql) => db.exec(sql),
    prepare: (sql) => {
      const statement = db.prepare(sql);
      return {
        get: (...params) => statement.get(...params) as never,
        run: (...params) => statement.run(...params),
        all: (...params) => {
          if (writes.test(sql) && left-- <= 0) throw new Error("Killed.");
          return statement.all(...params) as never;
        },
      };
    },
  };
  return {
    database,
    killAfter(rows: number, history = false) {
      left = rows;
      writes = history ? /^UPDATE messages SET labelIds/ : /^\s*INSERT INTO messages\s/;
    },
  };
}

async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function boot(
  seed?: (store: typeof import("@otter/extension-mail/core/storage/mail-store")) => void,
  opts: { imap?: boolean; database?: SqlDatabase } = {},
) {
  const { setPlatform } = await import("@otter/runtime/platform");
  const { startCore } = await import("../index.ts");
  const mailSync = await import("@otter/extension-mail/core/sync/mail-sync");
  const mailStore = await import("@otter/extension-mail/core/storage/mail-store");

  const files = new Map<string, Uint8Array>([
    ["accounts.json", new TextEncoder().encode(JSON.stringify([account]))],
  ]);
  const database = opts.database ?? (new DatabaseSync(":memory:") as unknown as SqlDatabase);
  const unused = () => {
    throw new Error("Not in this test.");
  };
  const platform: Platform = {
    kind: "desktop",
    appVersion: "test",
    log: () => {},
    database: () => database,
    files: {
      read: async (path) => files.get(path) ?? null,
      write: async (path, data) => {
        files.set(path, typeof data === "string" ? new TextEncoder().encode(data) : data);
      },
      remove: async (path) => {
        files.delete(path);
      },
      list: async () => [],
    },
    secrets: { get: async () => null, set: async () => {}, delete: async () => {} },
    userFiles: { open: unused, save: unused, pick: unused },
    google: {
      load: async () => {},
      addAccount: unused,
      cancelSignIn: () => {},
      isSignedIn: (accountId) => accountId === account.id,
      getAccessToken: async () => "token",
      getIdToken: unused,
      removeTokens: async () => {},
    },
    connect: opts.imap ? async () => gmailImap() : unused,
    relayUrl: "http://relay.test",
    relaySession: "bearer",
    broadcast: () => {},
    notify: ({ body }) => notified.push(body ?? ""),
    setUnreadCount: () => {},
    onResume: () => () => {},

    offlineDownloads: true,
  };

  setPlatform(platform);
  await seed?.(mailStore);
  const backend = await startCore(platform);
  onTestFinished(backend.shutdown);
  const status = async () => await Effect.runPromise(mailSync.getSyncStatus(account.id));
  const labelsOf = async (id: string) =>
    (await Effect.runPromise(mailStore.getAllMessageLabels(account.id))).get(id);
  const { invoke } = backend;
  return { mailSync, mailStore, status, labelsOf, invoke, shutdown: backend.shutdown };
}

beforeEach(() => {
  mail = new Map();
  historyId = 100;
  history = [];
  historyFloor = 0;
  fetches = [];
  threadFetches = [];
  labels = SYSTEM_LABELS.map((id) => ({ id, name: id, type: "system" }));
  imapOpen = true;
  imapLogins = 0;
  listings = [];
  pageSize = 500;
  modifies = [];
  refuse = new Set();
  deletedForever = [];
  drafts = new Map();
  posted = [];
  raws = [];
  failures = [];
  hold = null;
  held.clear();
  notified = [];
  vi.stubGlobal("fetch", fakeFetch);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// Real background syncs: well under a second alone, seconds on a busy CI runner.
describe("Gmail sync", { timeout: 15_000 }, () => {
  it("waits for queued mailbox work before finishing a background refresh", async () => {
    deliver("old", ["INBOX"]);
    const { mailSync, mailStore, status } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );

    deliver("background", ["INBOX", "UNREAD"]);
    let release!: () => void;
    hold = { ids: ["background"], until: new Promise((resolve) => (release = resolve)) };
    let finished = false;
    const refresh = Effect.runPromise(
      mailSync.syncAllAccounts({ force: true, trigger: "timer", wait: true }),
    ).then(() => {
      finished = true;
    });
    try {
      await until(() => held.has("background"), "the held refresh");
      expect(finished).toBe(false);
      expect((await status()).syncing).toBe(true);
    } finally {
      release();
      await refresh;
    }
    expect(
      (await Effect.runPromise(mailStore.getMessageDetail(account.id, "background")))?.bodyText,
    ).toBe("Body of background");
  });

  it("brings new mail while the first sync is still filling the mailbox", async () => {
    for (let i = 1; i <= 8; i++) deliver(`old${i}`, ["INBOX"], Date.now() - i * 60_000);
    let release!: () => void;
    hold = { ids: [...mail.keys()], until: new Promise((resolve) => (release = resolve)) };

    const { mailSync, mailStore, status } = await boot();
    await until(() => fetches.length > 0, "the fill to start");
    expect(await status()).toMatchObject({ syncing: true, phase: "full", fullSyncDone: false });

    const progress = (await status()).total;
    for (const id of ["new1", "new2", "new3"]) {
      deliver(id, ["INBOX", "UNREAD"]);
      mailSync.syncAccount(account.id, { force: true, trigger: "push" });
      await until(
        async () => (await Effect.runPromise(mailStore.getMessageDetail(account.id, id))) !== null,
        `mail ${id}`,
      );
      expect(await status()).toMatchObject({ syncing: true, phase: "full", total: progress });
    }
    expect(notified).toEqual(["Subject new1", "Subject new2", "Subject new3"]);

    release();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the fill to finish",
    );
    await until(async () => (await status()).download === null, "the downloads to finish");
    expect(listings).toEqual([null]);
    expect(await Effect.runPromise(mailStore.countAllMessages(account.id))).toBe(11);
    expect(fetches.every((f) => f.format === "full")).toBe(true);
    expect(new Set(fetches.map((f) => f.id)).size).toBe(fetches.length);
    expect(
      (await Effect.runPromise(mailStore.getMessageDetail(account.id, "old8")))?.bodyText,
    ).toBe("Body of old8");
  });

  it("picks a stopped first sync up where it was when new mail comes in, not from the start", async () => {
    for (let i = 1; i <= 7; i++) deliver(`old${i}`, ["INBOX"], Date.now() - i * 60_000);
    pageSize = 3;
    refuse.add("old5");

    const { mailSync, mailStore, status } = await boot();
    await until(
      async () => (await status()).error !== null && !(await status()).syncing,
      "the fill to stop",
    );
    expect(listings).toEqual([null, "3"]);
    expect(await Effect.runPromise(mailStore.countAllMessages(account.id))).toBe(3);

    deliver("new", ["INBOX", "UNREAD"]);
    mailSync.syncAccount(account.id, { force: true, trigger: "push" });
    await until(
      async () => (await Effect.runPromise(mailStore.getMessageDetail(account.id, "new"))) !== null,
      "the new mail",
    );
    expect(listings).toEqual([null, "3"]);

    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
    deliver("later", ["INBOX", "UNREAD"]);
    mailSync.syncAccount(account.id, { force: true, trigger: "push" });
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the fill to finish",
    );
    expect(listings).toEqual([null, "3", "3", "6"]);
    expect(await Effect.runPromise(mailStore.countAllMessages(account.id))).toBe(9);
    expect(fetches.filter((f) => f.id === "old1")).toHaveLength(1);
  });

  it("replays what changed during the first sync over what it wrote", async () => {
    deliver("a", ["INBOX", "UNREAD"], Date.now() - 60_000);
    deliver("b", ["INBOX"], Date.now() - 120_000);
    deliver("c", ["INBOX"], Date.now() - 180_000);
    let release!: () => void;
    hold = { ids: ["a", "b", "c"], until: new Promise((resolve) => (release = resolve)) };

    const { mailSync, mailStore, status, labelsOf } = await boot();
    await until(() => held.size === 3, "the fill's fetches");

    relabel("a", [], ["UNREAD"]);
    remove("b");
    relabel("c", ["STARRED"], []);
    mailSync.syncAccount(account.id, { force: true, trigger: "push" });
    await until(
      async () =>
        (await Effect.runPromise(mailStore.getSyncState(account.id))).historyId ===
        String(historyId),
      "the push",
    );

    release();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the fill and its replay",
    );
    await until(async () => (await labelsOf("b")) === undefined, "the replay");
    expect(await labelsOf("a")).toEqual(["INBOX"]);
    expect((await labelsOf("c"))?.sort()).toEqual(["INBOX", "STARRED"]);
    expect(await Effect.runPromise(mailStore.countAllMessages(account.id))).toBe(2);
  });

  it("picks a first sync killed between two writes up without fetching what it wrote", async () => {
    for (let i = 1; i <= 30; i++) deliver(`old${i}`, ["INBOX"], Date.now() - i * 60_000);
    const killable = killableDatabase();
    killable.killAfter(25);

    const first = await boot(undefined, { database: killable.database });
    await until(
      async () => (await first.status()).error !== null && !(await first.status()).syncing,
      "the kill",
    );
    expect(await Effect.runPromise(first.mailStore.countAllMessages(account.id))).toBe(25);

    await first.shutdown();
    killable.killAfter(Infinity);
    const { mailStore, status } = await boot(undefined, { database: killable.database });
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the fill to finish",
    );
    expect(await Effect.runPromise(mailStore.countAllMessages(account.id))).toBe(30);
    const fetched = (id: string) => fetches.filter((f) => f.id === id).length;
    expect(fetched("old1")).toBe(1);
    expect(fetched("old30")).toBe(2);
  });

  it("brings new mail cut off between two writes once, its counts moved once", async () => {
    deliver("old", ["INBOX"], Date.now() - 60_000);
    const killable = killableDatabase();
    const { mailSync, mailStore, status } = await boot(undefined, {
      database: killable.database,
    });
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );
    const inbox = async () =>
      (await Effect.runPromise(mailStore.getLabels(account.id))).find((l) => l.id === "INBOX");
    expect(await inbox()).toMatchObject({ total: 1, unread: 0 });

    for (let i = 1; i <= 30; i++) deliver(`new${i}`, ["INBOX", "UNREAD"]);
    killable.killAfter(25);
    mailSync.syncAccount(account.id, { force: true });
    await until(
      async () => (await status()).error !== null && !(await status()).syncing,
      "the kill",
    );
    expect(await Effect.runPromise(mailStore.countAllMessages(account.id))).toBe(26);
    expect(await inbox()).toMatchObject({ total: 26, unread: 25 });

    killable.killAfter(Infinity);
    mailSync.syncAccount(account.id, { force: true });
    await until(
      async () => (await status()).error === null && !(await status()).syncing,
      "the retry",
    );
    expect(await Effect.runPromise(mailStore.countAllMessages(account.id))).toBe(31);
    expect(await inbox()).toMatchObject({ total: 31, unread: 30 });
    expect(await Effect.runPromise(mailStore.countLabel(account.id, "INBOX"))).toEqual({
      total: 31,
      unread: 30,
    });
  });

  it("replays history after a partial write without applying its count deltas twice", async () => {
    for (let i = 1; i <= 30; i++) deliver(`old${i}`, ["INBOX", "UNREAD"]);
    const killable = killableDatabase();
    const { mailSync, mailStore, status } = await boot(undefined, {
      database: killable.database,
    });
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );
    const originalHistoryId = (await Effect.runPromise(mailStore.getSyncState(account.id)))
      .historyId;
    const inbox = async () =>
      (await Effect.runPromise(mailStore.getLabels(account.id))).find((l) => l.id === "INBOX");

    relabel("old1", ["STARRED"], []);
    for (let i = 1; i <= 30; i++) relabel(`old${i}`, [], ["UNREAD"]);
    relabel("old1", [], ["STARRED"]);
    killable.killAfter(25, true);
    mailSync.syncAccount(account.id, { force: true });
    await until(
      async () => (await status()).error !== null && !(await status()).syncing,
      "the kill",
    );
    expect((await Effect.runPromise(mailStore.getSyncState(account.id))).historyId).toBe(
      originalHistoryId,
    );
    expect(await inbox()).toMatchObject({ total: 30, unread: 5 });
    expect(await Effect.runPromise(mailStore.getMessageLabelIds(account.id, "old1"))).toEqual([
      "INBOX",
    ]);

    killable.killAfter(Infinity);
    mailSync.syncAccount(account.id, { force: true });
    await until(
      async () => (await status()).error === null && !(await status()).syncing,
      "the retry",
    );
    expect((await Effect.runPromise(mailStore.getSyncState(account.id))).historyId).toBe(
      String(historyId),
    );
    expect(await inbox()).toMatchObject({ total: 30, unread: 0 });
    expect(await Effect.runPromise(mailStore.countLabel(account.id, "INBOX"))).toEqual({
      total: 30,
      unread: 0,
    });
  });

  it("catches up an expired history feed from Gmail's listings, fetching only what's missing", async () => {
    const earlier = Date.now() - 3_600_000;
    const cached = [
      { id: "read", labelIds: ["INBOX", "UNREAD"] },
      { id: "archived", labelIds: ["INBOX"] },
      { id: "deleted", labelIds: ["INBOX"] },
    ];
    deliver("read", ["INBOX"], earlier);
    deliver("archived", ["STARRED"], earlier - 1);
    deliver("fresh", ["INBOX", "UNREAD"]);
    historyFloor = historyId;

    const { mailStore, status, labelsOf } = await boot(async (store) => {
      await Effect.runPromise(
        store.upsertMessageDetails(
          account.id,
          cached.map((m, i) => ({
            id: m.id,
            threadId: m.id,
            fromName: "Sender",
            fromEmail: "sender@example.test",
            to: "",
            subject: `Subject ${m.id}`,
            snippet: "",
            date: earlier - i,
            unread: m.labelIds.includes("UNREAD"),
            starred: false,
            labelIds: m.labelIds,
            hasAttachments: false,
            bodyHtml: null,
            bodyText: `Body of ${m.id}`,
            attachments: [],
          })),
        ),
      );
      await Effect.runPromise(
        store.setSyncState(account.id, { fullSyncDone: true, historyId: "50" }),
      );
      await Effect.runPromise(store.setKv(`spamTrashBackfilled:${account.id}`, "1"));
    });

    await until(async () => (await labelsOf("fresh")) !== undefined, "the missing mail");
    await until(async () => !(await status()).syncing, "the refresh to finish");
    expect(await labelsOf("read")).toEqual(["INBOX"]);
    expect(await labelsOf("archived")).toEqual(["STARRED"]);
    expect(await labelsOf("deleted")).toBeUndefined();
    expect((await Effect.runPromise(mailStore.getMessageDetail(account.id, "read")))?.unread).toBe(
      false,
    );
    expect(fetches.map((f) => f.id)).toEqual(["fresh"]);
    expect((await Effect.runPromise(mailStore.getSyncState(account.id))).historyId).toBe(
      String(historyId),
    );
  });

  it("fills a new mailbox over IMAP at once, then brings bodies inbox first, whole threads together", async () => {
    labels.push(
      { id: "Label_1", name: "Projects/Otter", type: "user" },
      { id: "CATEGORY_UPDATES", name: "CATEGORY_UPDATES", type: "system" },
      { id: "CATEGORY_PROMOTIONS", name: "CATEGORY_PROMOTIONS", type: "system" },
    );
    const hour = 3_600_000;
    deliver("a1", ["INBOX", "UNREAD"], Date.now() - 5 * hour, "a1");
    deliver("a2", ["SENT"], Date.now() - 4 * hour, "a1");
    deliver("b0", ["Label_1", "CATEGORY_UPDATES", "STARRED"], Date.now() - 3 * hour);
    deliver("c0", ["INBOX", "CATEGORY_PROMOTIONS"], Date.now() - 6 * hour);
    deliver("d0", ["SPAM", "UNREAD"], Date.now() - 2 * hour);
    deliver("e0", ["TRASH"], Date.now() - hour);

    const { mailStore, status, labelsOf } = await boot(undefined, { imap: true });
    await until(async () => (await status()).fullSyncDone, "the fill");
    expect(imapLogins).toBe(1);
    expect(await Effect.runPromise(mailStore.countAllMessages(account.id))).toBe(6);
    expect((await labelsOf("a1"))?.sort()).toEqual(["INBOX", "UNREAD"]);
    expect(await labelsOf("a2")).toEqual(["SENT"]);
    expect((await labelsOf("b0"))?.sort()).toEqual(["CATEGORY_UPDATES", "Label_1", "STARRED"]);
    expect((await labelsOf("c0"))?.sort()).toEqual(["CATEGORY_PROMOTIONS", "INBOX"]);
    expect((await labelsOf("d0"))?.sort()).toEqual(["SPAM", "UNREAD"]);
    expect(await labelsOf("e0")).toEqual(["TRASH"]);

    await until(
      async () => (await status()).download === null && threadFetches.length > 0,
      "the downloads",
    );
    await until(
      async () => (await Effect.runPromise(mailStore.countUndownloaded(account.id))) === 0,
      "every body",
    );
    expect(threadFetches).toEqual(["a1"]);
    expect(fetches.map((f) => f.id).sort()).toEqual(["b0", "c0", "d0", "e0"]);
    expect(fetches.every((f) => f.format === "full")).toBe(true);
    expect(fetches[0]?.id).toBe("c0");
    expect((await Effect.runPromise(mailStore.getMessageDetail(account.id, "b0")))?.snippet).toBe(
      "Subject b0",
    );
  });

  it("fills through the API when Gmail won't let the account in over IMAP", async () => {
    imapOpen = false;
    deliver("f1", ["INBOX"], Date.now() - 60_000);
    deliver("f2", ["INBOX", "UNREAD"], Date.now() - 120_000);
    const { mailStore, status } = await boot(undefined, { imap: true });
    await until(async () => (await status()).fullSyncDone && !(await status()).syncing, "the fill");
    expect(imapLogins).toBe(0);
    expect(await Effect.runPromise(mailStore.countAllMessages(account.id))).toBe(2);
    expect((await status()).error).toBeNull();
  });

  it("archives by taking INBOX off the conversation: into All Mail, no Archive folder", async () => {
    deliver("a", ["INBOX", "UNREAD"], Date.now() - 60_000, "t");
    deliver("b", ["SENT"], Date.now(), "t");
    const { mailStore, status, labelsOf, invoke } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );

    await invoke("gmail:modifyThread", {
      accountId: account.id,
      threadId: "t",
      removeLabelIds: ["INBOX"],
    });
    expect(modifies).toEqual([
      { threadId: "t", body: { addLabelIds: [], removeLabelIds: ["INBOX"] } },
    ]);
    expect(await labelsOf("a")).toEqual(["UNREAD"]);
    expect(await labelsOf("b")).toEqual(["SENT"]);
    expect(
      (await Effect.runPromise(mailStore.getLabels(account.id))).map((l) => l.id),
    ).not.toContain("ARCHIVE");
    const listed = async (labelId: string) =>
      (await Effect.runPromise(mailStore.getThreadsPage(account.id, labelId, 0, 10))).messages.map(
        (m) => m.threadId,
      );
    expect(await listed("ALL_MAIL")).toEqual(["t"]);
    expect(await listed("INBOX")).toEqual([]);

    await invoke("gmail:modifyThread", {
      accountId: account.id,
      threadId: "t",
      addLabelIds: ["INBOX"],
    });
    expect(modifies.at(-1)).toEqual({
      threadId: "t",
      body: { addLabelIds: ["INBOX"], removeLabelIds: [] },
    });
    expect(await listed("INBOX")).toEqual(["t"]);
  });

  it("empties Trash of what Gmail lists there, never mail restored elsewhere", async () => {
    deliver("trashed", ["TRASH"]);
    deliver("restored", ["TRASH"]);
    const { status, labelsOf, invoke } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );

    mail.get("restored")!.labelIds = ["INBOX"];
    await invoke("gmail:emptyFolder", { accountId: account.id, labelId: "TRASH" });
    expect(deletedForever).toEqual(["trashed"]);
    expect(mail.has("restored")).toBe(true);
    expect(await labelsOf("trashed")).toBeUndefined();
  });

  it("restores a missing sibling from the provider draft list after backfill", async () => {
    deliver("one", ["DRAFT"], Date.now(), "t");
    deliver("two", ["DRAFT"], Date.now(), "t");
    drafts = new Map([
      ["r-one", "one"],
      ["r-two", "two"],
    ]);
    const { mailStore, status, mailSync, labelsOf } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );
    await Effect.runPromise(mailStore.deleteMessage(account.id, "two"));
    expect(await labelsOf("two")).toBeUndefined();
    deliver("next", ["INBOX"], Date.now(), "t");
    mailSync.syncAccount(account.id, { force: true, trigger: "push" });
    await until(
      async () => !!(await labelsOf("next")) && !(await status()).syncing,
      "an incremental sync",
    );
    expect(await labelsOf("one")).toContain("DRAFT");
    expect(await labelsOf("two")).toContain("DRAFT");
    expect(await Effect.runPromise(mailStore.getDraftId(account.id, "two"))).toBe("r-two");
  });

  it("never opens another draft of the same thread as the one asked for", async () => {
    deliver("mine", ["DRAFT"], Date.now(), "t");
    deliver("phone", ["DRAFT"], Date.now(), "t");
    const { status, invoke } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );

    drafts = new Map([["r-phone", "phone"]]);
    const draftFor = (messageId: string) =>
      invoke("gmail:getDraftForMessage", { accountId: account.id, messageId });
    expect(await draftFor("phone")).toEqual({ draftId: "r-phone" });

    mail.set("mine-saved-again", { ...mail.get("mine")!, id: "mine-saved-again" });
    drafts = new Map([
      ["r-mine", "mine-saved-again"],
      ["r-phone", "phone"],
    ]);
    expect(await draftFor("mine")).toEqual({ draftId: null, gone: true });

    drafts = new Map([["r-mine", "mine-saved-again"]]);
    expect(await draftFor("mine")).toEqual({ draftId: null, gone: true });
    expect(await draftFor("mine-saved-again")).toEqual({ draftId: "r-mine" });
  });

  it("saves a reply draft with the headers that keep it in its conversation", async () => {
    deliver("first", ["INBOX"], Date.now() - 120_000, "t");
    deliver("answer", ["INBOX"], Date.now() - 60_000, "t");
    const { status, invoke } = await boot();
    await until(
      async () => (await status()).fullSyncDone && !(await status()).syncing,
      "the first sync",
    );

    await invoke("gmail:saveDraft", {
      accountId: account.id,
      threadId: "t",
      to: "sender@example.test",
      subject: "Re: Subject answer",
      body: "Thanks",
    });
    expect(raws).toHaveLength(1);
    expect(raws[0]).toMatch(/^In-Reply-To: <answer@example\.test>/m);
    expect(raws[0]).toMatch(/^References: .*<answer@example\.test>/m);
  });

  describe("sending", () => {
    const compose = { accountId: account.id, to: "you@example.test", subject: "Plans", body: "Hi" };
    async function saved(sessionKey: string) {
      const booted = await boot();
      await until(
        async () => (await booted.status()).fullSyncDone && !(await booted.status()).syncing,
        "the sync",
      );
      const draft = (await booted.invoke("gmail:saveDraft", { ...compose, sessionKey })) as {
        draftId: string;
      };
      posted = [];
      return { ...booted, draftId: draft.draftId };
    }
    const sent = () => [...mail.values()].filter((m) => m.labelIds.includes("SENT"));

    it("checks the other window's revision after its pending autosave lands", async () => {
      const { invoke, draftId } = await saved("one");
      const expectMessageId = drafts.get(draftId);
      const modify = (sessionKey: string, body: string) =>
        invoke("gmail:saveDraft", { ...compose, draftId, sessionKey, expectMessageId, body });
      const [first, second] = await Promise.all([modify("one", "mine"), modify("two", "theirs")]);
      expect(first).toMatchObject({ draftId, messageId: drafts.get(draftId) });
      expect(second).toMatchObject({ conflict: true, draftId, messageId: drafts.get(draftId) });
      expect(posted.filter((entry) => entry.startsWith("PUT"))).toHaveLength(1);
    });

    it("waits for the first autosave before sending the same composer", async () => {
      const { invoke, status } = await boot();
      await until(
        async () => (await status()).fullSyncDone && !(await status()).syncing,
        "the sync",
      );
      const params = { ...compose, sessionKey: "save-and-send" };
      const [_, result] = await Promise.all([
        invoke("gmail:saveDraft", params),
        invoke("gmail:sendMessage", params),
      ]);
      expect(result).toMatchObject({ status: "sent" });
      expect(drafts.size).toBe(0);
      expect(sent()).toHaveLength(1);
      expect(posted).toContain("POST /drafts/send");
      expect(posted).not.toContain("POST /messages/send");
    });

    it("sends the saved draft with drafts.send, with its own Message-ID, leaving no draft", async () => {
      const { invoke } = await saved("s1");
      await invoke("gmail:sendMessage", { ...compose, sessionKey: "s1" });
      expect(posted).toEqual(["POST /drafts/send"]);
      expect(drafts.size).toBe(0);
      expect(sent()).toHaveLength(1);
      expect(sent()[0]!.header).toMatch(/^<[0-9a-f]+@gmail\.test>$/);
    });

    it("sends a message with no subject", async () => {
      const { invoke } = await saved("s0");
      await invoke("gmail:sendMessage", { ...compose, subject: "", sessionKey: "s0" });
      expect(sent()).toHaveLength(1);
    });

    it("sends directly when saving the final draft fails, then deletes the draft", async () => {
      const { invoke, draftId } = await saved("s2");
      failures.push({ method: "PUT", path: `/drafts/${draftId}`, status: 400 });
      await invoke("gmail:sendMessage", { ...compose, body: "Changed", sessionKey: "s2" });
      expect(posted).toEqual([
        `PUT /drafts/${draftId}`,
        "POST /messages/send",
        `DELETE /drafts/${draftId}`,
      ]);
      expect(drafts.size).toBe(0);
      expect(sent()).toHaveLength(1);
    });

    it("finds a send whose answer was lost in Sent, by its Message-ID", async () => {
      const { invoke } = await saved("s3");
      failures.push({ method: "POST", path: "/drafts/send", status: 500, apply: true });
      expect(await invoke("gmail:sendMessage", { ...compose, sessionKey: "s3" })).toMatchObject({
        status: "sent",
      });
      expect(sent()).toHaveLength(1);
      expect(drafts.size).toBe(0);
    });

    it("keeps an uncertain send for review, and deletes nothing", async () => {
      const { invoke, draftId } = await saved("s4");
      failures.push({ method: "POST", path: "/drafts/send", status: 500 });
      expect(await invoke("gmail:sendMessage", { ...compose, sessionKey: "s4" })).toMatchObject({
        status: "uncertain",
      });
      expect([...drafts.keys()]).toEqual([draftId]);
      expect(posted.some((p) => p.startsWith("DELETE"))).toBe(false);
      expect(await invoke("gmail:listSchedules", {})).toMatchObject([
        { state: "failed", error: "May have been sent. Check Sent before sending again." },
      ]);
    });

    it("fails a refused send, keeping the one draft", async () => {
      const { invoke, draftId } = await saved("s5");
      failures.push({ method: "POST", path: "/drafts/send", status: 400 });
      await expect(invoke("gmail:sendMessage", { ...compose, sessionKey: "s5" })).rejects.toThrow(
        "400",
      );
      expect([...drafts.keys()]).toEqual([draftId]);
      expect(sent()).toEqual([]);
    });
  });
});
